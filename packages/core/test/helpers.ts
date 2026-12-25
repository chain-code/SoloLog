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

const FAKE_HUGO = path.join(import.meta.dirname,"fixtures","fake-hugo.mjs");
/** 在临时目录里放一个叫 hugo 的可执行文件（Windows 上是 hugo.cmd），转给 fake-hugo.mjs */
export async function fakeHugoBin(): Promise<string> {
  const bin = await tempDir("bin");
  if (process.platform === "win32") {
    const shim = path.join(bin, "hugo.cmd");
    await fs.writeFile(shim, `@"${process.execPath}" "${FAKE_HUGO}" %*\r\n`);
    return shim;
  }
  const shim = path.join(bin, "hugo");
  await fs.writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_HUGO}" "$@"\n`, { mode: 0o755 });
  return shim;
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

const FAKE_AI_CLI = path.join(import.meta.dirname, "fixtures", "fake-ai-cli.mjs");

/**
 * 假的 AI 工具（docs/architecture.md 12.1 节）：临时目录里放一个可执行文件（Windows 上是 .cmd），转给 fake-ai-cli.mjs。
 * 测试把三个工具的命令都指到它（AiDeps.toolPath）；它怎么回由环境变量 FAKE_AI_SCRIPT 指的文件定
 */
export async function fakeAiTool(): Promise<string> {
  const bin = await tempDir("ai-bin");
  if (process.platform === "win32") {
    const shim = path.join(bin, "fake-ai.cmd");
    await fs.writeFile(shim, `@"${process.execPath}" "${FAKE_AI_CLI}" %*\r\n`);
    return shim;
  }
  const shim = path.join(bin, "fake-ai");
  await fs.writeFile(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AI_CLI}" "$@"\n`, { mode: 0o755 });
  return shim;
}
