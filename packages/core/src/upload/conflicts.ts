import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { conflictFiles, conflictStages } from "../git/git.ts";

/** 冲突标记：<<<<<<< 、>>>>>>> 开头的行 */
const CONFLICT_MARKER = /^(<{7}|>{7})(\s|$)/m;

/**
 * 上次合并留下的冲突（P-2），文件里还留着冲突标记的：这时 git add 会把标记一起提交、推上去，所以先拦下。
 * 已经改好（没有标记了）的照常提交，git add 就算解决了冲突。
 */
export async function unresolvedConflicts(repo: string): Promise<string[]> {
  const unresolved: string[] = [];
  for (const file of await conflictFiles(repo)) {
    const text = await readFile(path.join(repo, ...file.split("/")), "utf8").catch(() => "");
    if (CONFLICT_MARKER.test(text)) {
      unresolved.push(file);
    }
  }
  return unresolved;
}

/** 文件开头这么多字节里有 0 就当二进制文件（和 git 的判断一样） */
const BINARY_PROBE_BYTES = 8000;

async function binaryConflict(repo:string, file:string) {
  const absolute = path.join(repo, ...file.split("/"));
  const info = await lstat(absolute).catch(() => null);
  const bytes = info?.isFile() ? await readFile(absolute).catch(() => null) : null;
  return bytes && bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);
}

/**
 * P-2：没法在文件里改的冲突（文件里没有冲突标记）要说清楚现在文件夹里留的是哪一份、重新上传会怎样：
 * 一边改了一边删了的；图片这类二进制文件两边都改了的（文件夹里是这台电脑的版本）。
 */
export async function conflictNotes(repo: string, files: readonly string[]): Promise<string[]> {
  const notes: string[] = [];
  for (const file of files) {
    const stages = await conflictStages(repo, file);
    if (!stages.has(2) && stages.has(3)) {
      notes.push(`${file}：这台电脑删了它，另一边改了它。文件夹里现在是另一边改过的版本，重新上传就保留它；要删掉，先删了这个文件再上传`);
      continue;
    }
    if (stages.has(2) && !stages.has(3)) {
      notes.push(`${file}：这台电脑改了它，另一边删了它。文件夹里现在是这台电脑改过的版本，重新上传就保留它；要删掉，先删了这个文件再上传`);
      continue;
    }
    if (await binaryConflict(repo,file)) {
      notes.push(`${file}：两边都改了，这类文件没法合并。文件夹里现在是这台电脑上的版本，重新上传就用这一版；要用另一边的，把那份拷过来覆盖后再上传`);
    }
  }
  return notes;
}
