import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createCore, silentLogger } from "@sololog/core";
import { createServer } from "../src/server.ts";

const created: string[] = [];

/** 新建一个临时目录，测试结束时由 cleanupTempDirs 删掉 */
export async function tempDir(name = "test"): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), `sololog-mcp-${name}-`)));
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

/** 一个最小的合格内容仓库（根目录有 _index.md 和 docs/），再按「相对路径 → 内容」写一批文件 */
export async function makeVault(files: Record<string, string> = {}): Promise<string> {
  const root = await tempDir("vault");
  for (const [relative, content] of Object.entries({ "_index.md": "---\ntitle: 首页\n---\n\n首页正文\n", ...files })) {
    const absolute = path.join(root, ...relative.split("/"));
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content);
  }
  await fs.mkdir(path.join(root, "docs"), { recursive: true });
  return root;
}

/** 进程内起服务端和客户端（SDK 的内存传输），core 用临时目录；返回客户端和收尾函数 */
export async function connect(vault: string, options: { readOnly?: boolean; watch?: boolean; settings?: Record<string, unknown> } = {}) {
  const dataDir = await tempDir("data");
  if (options.settings) {
    await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify(options.settings));
  }
  const core = await createCore({
    dataDir,
    mode: "mcp",
    logger: silentLogger,
    vaultPath: vault,
    watch: options.watch ?? false,
    index: true,
  });
  const server = createServer(core, { readOnly: options.readOnly ?? false, version: "test" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "sololog-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    core,
    /** 调一个工具，返回它的文本和是否失败 */
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as Array<{ type: string; text?: string }>;
      return { text: content.map((item) => item.text ?? "").join("\n"), isError: result.isError === true };
    },
    async close() {
      await client.close();
      await server.close();
      await core.close();
    },
  };
}
