import { cp, lstat, mkdir, readdir, realpath, rename } from "node:fs/promises";
import path from "node:path";
import dayjs from "dayjs";
import pLimit from "p-limit";
import prettyBytes from "pretty-bytes";
import { AppError } from "../contract/errors.ts";
import type { JobContext, JobOutcome } from "../jobs/runner.ts";
import { isDirectory, isErrno } from "../util/fsx.ts";
import { isInsideRoot } from "../vault/paths.ts";

export interface BackupInput {
  source: string;
  backupRoot: string;
  now?: () => Date;
}

export interface ScanResult {
  directories: number;
  /** 普通文件和符号链接 */
  files: Set<string>;
  bytes: number;
}

/** 备份目录的名字：<年>年<月>月<日>日<时>时<分>分<秒>秒-备份（P-6） */
export function snapshotName(date: Date): string {
  return `${dayjs(date).format("YYYY年MM月DD日HH时mm分ss秒")}-备份`;
}

/** 复制过程中文件夹名字后面带的标记：取消、失败的备份一眼看得出来不完整（P-6） */
export const PARTIAL_SUFFIX = "（未完成）";

/**
 * 在备份目录下建这次的文件夹（P-6）：同名已存在时加 -01、-02…；先建成带「（未完成）」的名字，复制完再改成正式的名字。
 * 用 mkdir 不带 recursive，已存在会报错，不会和别的进程撞上。
 */
export async function createSnapshotDir(backupRoot: string, name: string): Promise<{ partial: string; final: string }> {
  for (let index = 0; index < 100; index += 1) {
    const final = path.join(backupRoot, index === 0 ? name : `${name}-${String(index).padStart(2, "0")}`);
    if (await exists(final)) {
      continue;
    }
    const partial = `${final}${PARTIAL_SUFFIX}`;
    try {
      await mkdir(partial);
      return { partial, final };
    } catch (error) {
      if (!isErrno(error, "EEXIST")) {
        throw error;
      }
    }
  }
  throw new AppError("conflict", `备份目录下同名的文件夹太多了：${name}`);
}

async function exists(target: string): Promise<boolean> {
  return lstat(target).then(
    () => true,
    () => false,
  );
}

/** 扫描全部目录和文件（含 .git/，不跟随符号链接），记目录数、文件数、总大小 */
export async function scanSource(source: string, checkCancelled: () => void = () => undefined): Promise<ScanResult> {
  const entries = await readdir(source, { recursive: true, withFileTypes: true });
  const files = new Set<string>();
  let directories = 0;
  const sized: string[] = [];
  for (const entry of entries) {
    const full = path.join(entry.parentPath, entry.name);
    if (entry.isDirectory()) {
      directories += 1;
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      files.add(full);
      if (entry.isFile()) {
        sized.push(full);
      }
    }
  }
  const limit = pLimit(32);
  const sizes = await Promise.all(
    sized.map((file) =>
      limit(async () => {
        checkCancelled();
        return (await lstat(file)).size;
      }),
    ),
  );
  return { directories, files, bytes: sizes.reduce((sum, size) => sum + size, 0) };
}

/**
 * 一键备份（P-6，docs/architecture.md 5.5 节）：把内容仓库整个复制一份，阶段为 prepare、scan、copy。
 * 复制交给 Node 的 fs.cp（含 .git/，符号链接原样复制、不跟过去）；它每个文件调一次 filter，在那里记进度、检查取消。
 * 复制到带「（未完成）」的文件夹，完成后才改成正式的名字。
 */
export async function runBackup(context: JobContext, input: BackupInput): Promise<JobOutcome> {
  const { source, backupRoot } = input;
  context.stage("prepare");
  if (!backupRoot) {
    throw new AppError("not_configured", "没有设置备份目录，请先在设置里选择", { setting: "backupRootPath" });
  }
  if (!source || !(await isDirectory(source))) {
    throw new AppError("not_configured", `内容仓库不存在：${source}`, { setting: "vaultPath" });
  }
  context.log("info", `内容仓库：${source}`);
  context.log("info", `备份目录：${backupRoot}`);
  // 按真实路径比：备份目录是指回内容仓库里的链接、或者只是大小写不同时，会把自己复制进自己
  if (isInsideRoot(source, backupRoot)) {
    throw new AppError("bad_request", "备份目录不能放在内容仓库里面，请在设置里换一个", { setting: "backupRootPath" });
  }
  await mkdir(backupRoot, { recursive: true });
  if (isInsideRoot(await realpath(source), await realpath(backupRoot))) {
    throw new AppError("bad_request", "备份目录不能放在内容仓库里面，请在设置里换一个", { setting: "backupRootPath" });
  }
  const { partial, final } = await createSnapshotDir(backupRoot, snapshotName((input.now ?? (() => new Date()))()));
  context.result({ snapshotPath: partial });
  context.log("success", `已创建备份目录：${partial}`);

  context.stage("scan");
  const scan = await scanSource(source, context.checkCancelled);
  const total = scan.files.size;
  context.log("info", `扫描完成：${scan.directories} 个目录，${total} 个文件，共 ${prettyBytes(scan.bytes)}`);

  context.stage("copy");
  let copied = 0;
  await cp(source, partial, {
    recursive: true,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    // 目标是刚建的空目录，不会覆盖到别的东西
    filter: (from) => {
      context.checkCancelled();
      if (scan.files.has(from)) {
        copied += 1;
        if (copied === 1 || copied % 25 === 0) {
          context.log("stdout", `正在复制第 ${copied}/${total} 个文件：${path.relative(source, from)}`);
        }
      }
      return true;
    },
  });
  context.log("stdout", `已复制 ${total}/${total} 个文件（${prettyBytes(scan.bytes)}）`);
  await rename(partial, final);
  context.result({ snapshotPath: final });
  context.log("info", `备份目录改成正式的名字：${final}`);
  return { status: "success", message: "备份完成" };
}
