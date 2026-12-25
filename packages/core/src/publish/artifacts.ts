import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertTree, readBlob, stop, type GitTree } from "../git/objects.ts";
import type { JobContext } from "../jobs/runner.ts";
import { isErrno } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";

export type Manifest = Record<string, string>;

export function digest(files: Manifest) {
  return sha256Hex(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))));
}

function checkSegment(segment: string) {
  if (/^(?:\.git|git~1|)$/i.test(segment) || /[\p{Cc}:\\]|[. ]$/u.test(segment)) stop("部署产物路径不安全，请核对 " + segment);
}

async function readOrdinary(file: string) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) stop("部署产物必须是独立普通文件，请核对 " + file);
  return readFile(file);
}

/** 同一份字节分别核对公开清单和 Git 原件。只跳过部署根本身的 .git，忽略文件也在审查范围内。 */
export async function artifacts(root: string, algorithm: string, repository = false) {
  const entries = new Map<string, string>();
  const objects: GitTree = new Map();
  async function visit(prefix: string) {
    const directory = path.join(root, prefix);
    if (!(await lstat(directory)).isDirectory()) stop("部署产物目录不能是链接");
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (repository && !prefix && item.name === ".git") continue;
      checkSegment(item.name);
      const name = prefix + item.name;
      if (item.isDirectory()) await visit(name + "/");
      else {
        const bytes = await readOrdinary(path.join(root, name));
        entries.set(name, sha256Hex(bytes));
        objects.set(name, blobId(algorithm, bytes));
      }
    }
  }
  await visit("");
  return { files: Object.fromEntries(entries), objects };
}

function blobId(algorithm: string, bytes: Buffer) {
  return createHash(algorithm).update("blob " + bytes.length + "\0").update(bytes).digest("hex");
}

/** 未推送时只用真实父提交对象恢复旧清单，不能相信已被新产物覆盖的部署目录。 */
export async function priorFiles(root: string, algorithm: string, tree: GitTree): Promise<Manifest> {
  const files: Manifest = Object.create(null);
  for (const [name, id] of tree) {
    const bytes = await readBlob(root, id);
    if (blobId(algorithm, bytes) !== id) stop("旧部署对象与父提交不一致，请核对 " + name);
    files[name] = sha256Hex(bytes);
  }
  return files;
}

export function verifyFiles(expected: Manifest, actual: Manifest, label: string) {
  assertTree(new Map(Object.entries(expected)), new Map(Object.entries(actual)), label);
}

/** 逐层建目录，不能让已经存在的符号链接或目录联接把写入引向别处。 */
async function location(root: string, name: string, create: boolean) {
  const parts = name.split("/");
  parts.forEach(checkSegment);
  parts.pop();
  let directory = root;
  if (!(await lstat(root)).isDirectory()) stop("部署根已变化，请重新检查公开范围");
  for (const part of parts) {
    directory = path.join(directory, part);
    if (create) await mkdir(directory).catch((error) => {
      if (!isErrno(error, "EEXIST")) throw error;
    });
    if (!(await lstat(directory)).isDirectory()) stop("部署目录已变更，请重新核对 " + name);
  }
  return path.join(root, name);
}

async function verified(root: string, name: string, expected: string) {
  const bytes = await readOrdinary(await location(root, name, false));
  if (sha256Hex(bytes) !== expected) stop("部署产物已变化，请重新核对 " + name);
  return bytes;
}

/** 只交付核验过的产物，不清空目标。删除范围已由上层按上版归属和残留二次确认限定。 */
export async function transfer(job: JobContext, root: string, files: Manifest, output: string, manifest: Manifest) {
  for (const name of new Set([...Object.keys(files), ...Object.keys(manifest)])) {
    const before = Object.hasOwn(files, name);
    const after = Object.hasOwn(manifest, name);
    if (files[name] === manifest[name]) continue;
    job.checkCancelled();
    const bytes = after ? await verified(output, name, manifest[name]) : null;
    if (before) {
      await verified(root, name, files[name]);
      await unlink(path.join(root, name));
    }
    if (bytes) await writeFile(await location(root, name, true), bytes, { flag: "wx" });
    job.log("info", (before ? (after ? "变更 " : "移除 ") : "新增 ") + name);
  }
}
