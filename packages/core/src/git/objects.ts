import { AppError } from "../contract/errors.ts";

import { gitQuery } from "./git.ts";

export type GitTree = Map<string, string>;
export function stop(message: string): never {
  throw new AppError("conflict", message);
}

export function binaryFile(name: string, bytes: Uint8Array) {
  return /\.(?:exe|dll|zip|bin|pkg|msi|dmg|png|jpg|jpeg|pdf|webp|gif|mp4|gz)$/i.test(name) || bytes.subarray(0, 8000).includes(0);
}

/** ls-files --stage 与 ls-tree 的 -z 输出。保留原始路径，不能用空格或换行拆文件名。 */
export function readTree(repo: string, ref?: string): Promise<GitTree> {
  return treeObjects(repo, ref, false);
}

/** 上传只比较 Git 对象，未变的链接与子模块不要求作为普通文件读取。 */
export function uploadTree(repo: string, ref?: string): Promise<GitTree> {
  return treeObjects(repo, ref, true);
}

async function treeObjects(repo: string, ref: string | undefined, upload: boolean): Promise<GitTree> {
  const args = ref ? ["ls-tree", "-rz", "--full-tree", ref] : ["ls-files", "-sz"];
  const rows = await gitQuery(repo).raw(args);
  const result: GitTree = new Map();
  for (const row of rows.split("\0").filter(Boolean)) {
    const tab = row.indexOf("\t");
    const name = row.slice(tab + 1);
    const [mode, second, third] = row.slice(0, tab).split(" ");
    if (!upload && !/^100(?:644|755)$/.test(mode)) stop(`${name} 是链接或子模块，请先核对`);
    if (!ref && third !== "0") continue;
    const id = ref ? third : second;
    result.set(name, mode === "160000" ? "gitlink:" + id : id);
  }
  return result;
}

export function assertTree(expected: GitTree, actual: GitTree, stage: string) {
  for (const key of new Set([...expected.keys(), ...actual.keys()])) {
    if (expected.get(key) !== actual.get(key)) stop(`${stage}与核准原件不一致，请核对 ${key}`);
  }
}

export async function readBlob(repo: string, id: string): Promise<Buffer> {
  return gitQuery(repo).binaryCatFile(["blob", id]);
}

