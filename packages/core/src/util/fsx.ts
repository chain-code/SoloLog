import { randomBytes } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { writeFile } from "atomically";

/** 同目录原子写的临时文件。即使进程中断，目录树、文件监听和上传也会忽略它。 */
export const TEMP_FILE_SUFFIX = ".sololog-tmp";

export function isTempFile(name: string): boolean {
  return name.endsWith(TEMP_FILE_SUFFIX);
}

export function tempFileFor(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString("hex")}${TEMP_FILE_SUFFIX}`);
}

/**
 * 原子写（docs/architecture.md 3.3 节）：用 atomically 先写临时文件再改名覆盖；
 * 目标被占用（Windows 上的 EPERM、EBUSY 等）时它会自己重试，父目录不存在时自己建。
 */
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  await writeFile(file, data, { tmpCreate: tempFileFor });
}

export async function statOrNull(target: string): Promise<Stats | null> {
  try {
    return await fs.stat(target);
  } catch {
    return null;
  }
}

export async function isDirectory(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isDirectory() ?? false;
}

export async function isFile(target: string): Promise<boolean> {
  return (await statOrNull(target))?.isFile() ?? false;
}

export function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === code;
}
