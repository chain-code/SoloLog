import { randomBytes } from "node:crypto";
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import { writeFile } from "atomically";

/**
 * 原子写的临时文件名（docs/architecture.md 3.3 节）：同目录下的 .<文件名>.<随机串>.sololog-tmp。
 * 以 . 开头，目录树不显示；文件监听按这个后缀忽略。
 */
/** 原子写的临时文件名的后缀；进程在写到一半时被结束会留下这种文件，上传时不提交（git/upload.ts） */
export const TEMP_FILE_SUFFIX = ".sololog-tmp";

/** 是不是原子写留下的临时文件 */
export function isTempFile(name: string): boolean {
  return name.endsWith(TEMP_FILE_SUFFIX);
}

export function tempFileFor(file: string): string {
  return path.join(path.dirname(file), `.${path.basename(file)}.${randomBytes(4).toString("hex")}.sololog-tmp`);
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
