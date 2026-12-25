import { constants, copyFile, lstat, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { conflict } from "../contract/errors.ts";
import { isErrno, tempFileFor } from "../util/fsx.ts";
import { sha256File } from "../util/hash.ts";
import type { WorkspaceFiles } from "./workspace.ts";

export const backupName = "hindsight.zip";

async function inspect(file: string) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) conflict("记忆包必须是普通文件，不能使用链接或目录");
  return { file, size: stat.size, digest: await sha256File(file), at: stat.mtime.toISOString(), version: "" };
}

async function existingBackup(file: string) {
  try {
    return await inspect(file);
  } catch (error) {
    if (isErrno(error, "ENOENT")) return null;
    throw error;
  }
}

interface Replacement {
  expected: string | null;
  source: Awaited<ReturnType<typeof inspect>>;
}

/** MEM-09 仅允许在当前资料根替换同名包，不扩大文章和附件的可写范围。 */
export async function vaultBackup(files: WorkspaceFiles, request?: Replacement) {
  const file = path.join(files.root, backupName);
  files.check();
  if (!request) return existingBackup(file);
  const { source, expected } = request;
  const temp = tempFileFor(file);
  await copyFile(source.file, temp, constants.COPYFILE_EXCL);
  try {
    const copy = await inspect(temp);
    if (copy.digest !== source.digest || copy.size !== source.size) conflict("记忆包校验未通过，保留上次备份");
    const previous = await existingBackup(file);
    const digest = previous ? previous.digest : null;
    if (digest !== expected) conflict("资料仓库中的记忆包已变化，请重新核对");
    files.check();
    await rename(temp, file);
    return { ...source, file };
  } finally {
    await unlink(temp).catch(() => {});
  }
}
