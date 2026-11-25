import { lstat, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import type { FileStatusResult } from "simple-git";
import { AppError } from "../contract/errors.ts";
import type { ChangeEntry, ChangesView, FileDiff } from "../contract/jobs.ts";
import { isTempFile } from "../util/fsx.ts";
import { isInsideRoot } from "../vault/paths.ts";
import { gitQuery, requireGitRepo } from "./git.ts";

/** 差异、全文超过这么大就不显示 */
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_BYTES = 1024 * 1024;

/** git status 的两位状态码 → 新增、修改、删除、改名、冲突（P-3） */
export function changeKind(file: Pick<FileStatusResult, "index" | "working_dir">): ChangeEntry["kind"] {
  const { index, working_dir: work } = file;
  if (index === "U" || work === "U" || (index === "A" && work === "A") || (index === "D" && work === "D")) {
    return "conflicted";
  }
  if (index === "R") {
    return "renamed";
  }
  if (index === "D" || work === "D") {
    return "deleted";
  }
  if (index === "?" || index === "A" || index === "C") {
    return "added";
  }
  return "modified";
}

async function statusOf(repo: string) {
  await requireGitRepo(repo, "内容仓库", "vaultPath");
  return gitQuery(repo).status();
}

/** P-3：内容仓库里还没提交的改动，加上已经提交、还没推送的提交数 */
export async function listChanges(repo: string): Promise<ChangesView> {
  const status = await statusOf(repo);
  const entries = status.files
    // 应用写到一半留下的临时文件不算改动（上传时也不提交）
    .filter((file) => !isTempFile(file.path))
    .map((file): ChangeEntry => ({ path: file.path, ...(file.from ? { from: file.from } : {}), kind: changeKind(file) }))
    // 和 git 一样按码点排，不随系统语言变
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { repo, entries, ahead: status.ahead };
}

function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** 新增（还没跟踪）的文件：读全文；二进制、太大的不读；符号链接只说明指向哪里，不跟过去 */
async function untrackedContent(top: string, entry: ChangeEntry): Promise<FileDiff> {
  const file = path.resolve(top, ...entry.path.split("/"));
  if (!isInsideRoot(top, file)) {
    throw new AppError("bad_request", "路径不在仓库里");
  }
  const info = await lstat(file);
  if (info.isSymbolicLink()) {
    return { path: entry.path, kind: entry.kind, content: `符号链接 → ${await readlink(file)}\n` };
  }
  if (!info.isFile()) {
    return { path: entry.path, kind: entry.kind, binary: true };
  }
  if (info.size > MAX_CONTENT_BYTES) {
    return { path: entry.path, kind: entry.kind, tooLarge: true };
  }
  const bytes = await readFile(file);
  return looksBinary(bytes)
    ? { path: entry.path, kind: entry.kind, binary: true }
    : { path: entry.path, kind: entry.kind, content: bytes.toString("utf8") };
}

/**
 * P-3：一个文件的差异。只认现在 git status 里有的文件（界面传来的路径不能拿去读别的文件）；
 * 已跟踪的用 git diff HEAD（暂存的、没暂存的合在一起），新增的读全文。
 */
export async function changeDiff(repo: string, filePath: string): Promise<FileDiff> {
  const status = await statusOf(repo);
  const file = status.files.find((item) => item.path === filePath);
  if (!file) {
    throw new AppError("not_found", "这个文件已经没有未上传的改动了");
  }
  const entry: ChangeEntry = { path: file.path, ...(file.from ? { from: file.from } : {}), kind: changeKind(file) };
  const git = gitQuery(repo);
  const top = (await git.revparse(["--show-toplevel"])).trim();
  if (file.index === "?") {
    return untrackedContent(path.resolve(top), entry);
  }
  const paths = entry.from ? [entry.from, entry.path] : [entry.path];
  let patch: string;
  try {
    patch = await git.diff(["HEAD", "-M", "--", ...paths]);
  } catch {
    // 还没有任何提交（没有 HEAD）时，退回到和暂存区比
    patch = await git.diff(["-M", "--", ...paths]);
  }
  if (Buffer.byteLength(patch, "utf8") > MAX_PATCH_BYTES) {
    return { path: entry.path, kind: entry.kind, tooLarge: true };
  }
  if (/^Binary files .* differ$/m.test(patch) && !/^@@/m.test(patch)) {
    return { path: entry.path, kind: entry.kind, binary: true };
  }
  return { path: entry.path, kind: entry.kind, patch };
}
