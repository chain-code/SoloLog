import { lstat, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";
import type { FileStatusResult } from "simple-git";
import { AppError } from "../contract/errors.ts";
import type { BinaryVersion, ChangeEntry, ChangesView, FileDiff } from "../contract/jobs.ts";
import { credential } from "../jobs/runner.ts";
import { isErrno } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { isInsideRoot } from "../vault/paths.ts";
import { gitQuery, requireGitRepo } from "../git/git.ts";
import { allowedPath } from "./scope.ts";
import { binaryFile, readBlob, uploadTree, stop } from "../git/objects.ts";

/** 差异、全文超过这么大就不显示 */
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_BYTES = 1024 * 1024;

/** git status 的两位状态码 → 新增、修改、删除、改名、冲突（P-3） */
export function changeKind(file: Pick<FileStatusResult, "index" | "working_dir">): ChangeEntry["kind"] {
  const { index, working_dir: work } = file;
  if ([index, work].includes("U") || ["AA", "DD"].includes(index + work)) {
    return "conflicted";
  }
  if (index === "R") {
    return "renamed";
  }
  if ([index, work].includes("D")) {
    return "deleted";
  }
  if (["?", "A", "C"].includes(index)) {
    return "added";
  }
  return "modified";
}

async function statusOf(repo: string) {
  await requireGitRepo(repo, "内容仓库", "vaultPath");
  return gitQuery(repo).status(["--untracked-files=all"]);
}

/** P-3：内容仓库里还没提交的改动，加上已经提交、还没推送的提交数 */
export async function listChanges(repo: string): Promise<ChangesView> {
  const status = await statusOf(repo);
  const entries = status.files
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

async function localBytes(repo: string, name: string): Promise<Buffer | undefined> {
  const file = path.join(repo, name);
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || !isInsideRoot(await realpath(repo), await realpath(file))) stop("不能预览链接或仓库外的文件");
    return await readFile(file);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return undefined;
    throw error;
  }
}

function summary(bytes: Buffer | undefined): BinaryVersion | undefined {
  if (!bytes) return;
  const digest = sha256Hex(bytes);
  return { version: digest.slice(0, 12), size: bytes.length, digest };
}

async function diffBlob(repo: string, id?: string) {
  if (!id) return;
  if (id.startsWith("gitlink:")) stop("子模块只显示提交变更");
  return readBlob(repo, id);
}

async function comparedFiles(repo: string, entry: ChangeEntry, index: boolean) {
  const { path: name, from = name } = entry;
  if (!allowedPath(name)) stop("路径不在仓库里");
  const prior = await uploadTree(repo, index ? "HEAD" : undefined);
  const before = await diffBlob(repo, prior.get(from));
  const after = index ? await diffBlob(repo, (await uploadTree(repo)).get(name)) : await localBytes(repo, name);
  return { before, after };
}

function safeText(text: string) {
  if (credential(text)) stop("疑似包含凭据，已隐藏差异");
  return text;
}

async function scopedDiff(repo: string, entry: ChangeEntry, index: boolean): Promise<FileDiff> {
  const { before, after } = await comparedFiles(repo, entry, index);
  const result = { path: entry.path, kind: entry.kind };
  if ([before, after].some(data => data && binaryFile(entry.path, data))) {
    return { ...result, binary: true, before: summary(before), after: summary(after) };
  }
  if (after && !before) return { ...result, content: safeText(after.toString("utf8")) };
  const names = entry.from ? [entry.from, entry.path] : [entry.path];
  const flags = index ? ["--cached"] : [];
  const patch = await gitQuery(repo).diff(["--no-ext-diff", "--no-textconv", "-M", ...flags, "--", ...names.map(key => ":(literal)" + key)]);
  return { ...result, patch: safeText(patch) };
}

/**
 * P-3：一个文件的差异。只认现在 git status 里有的文件（界面传来的路径不能拿去读别的文件）；
 * 已跟踪的用 git diff HEAD（暂存的、没暂存的合在一起），新增的读全文。
 */
export async function changeDiff(repo: string, filePath: string, scope?: ChangeEntry["scope"]): Promise<FileDiff> {
  const status = await statusOf(repo);
  const file = status.files.find((item) => item.path === filePath);
  if (!file) {
    throw new AppError("not_found", "这个文件已经没有未上传的改动了");
  }
  const entry: ChangeEntry = { path: file.path, ...(file.from ? { from: file.from } : {}), kind: changeKind(file) };
  if (scope) return scopedDiff(repo, entry, scope === "index");
  return combinedDiff(repo, entry, file.index);
}

async function combinedDiff(repo: string, entry: ChangeEntry, index: string): Promise<FileDiff> {
  const git = gitQuery(repo);
  const top = (await git.revparse(["--show-toplevel"])).trim();
  if (index === "?") {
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
