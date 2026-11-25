import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const created: string[] = [];

/** 新建一个临时目录，测试结束时由 cleanupTempDirs 删掉 */
export async function tempDir(name = "test"): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `sololog-${name}-`));
  created.push(dir);
  return dir;
}

export async function cleanupTempDirs(): Promise<void> {
  while (created.length > 0) {
    const dir = created.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
}

/** 按「相对路径 → 内容」写一批文件 */
export async function writeFiles(root: string, files: Record<string, string | Uint8Array>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, ...relative.split("/"));
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content);
  }
}

/** 一个最小的合格内容仓库：根目录有 _index.md 和 docs/ */
export async function makeVault(files: Record<string, string | Uint8Array> = {}): Promise<string> {
  const root = await tempDir("vault");
  await writeFiles(root, { "_index.md": "---\ntitle: Home\n---\n\n首页正文\n", ...files });
  await fs.mkdir(path.join(root, "docs"), { recursive: true });
  return root;
}
