import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = path.resolve(packageRoot, "..", "..");
const mainSource = path.join(packageRoot, "src", "main.ts");
const bundle = path.join(packageRoot, "dist", "sololog-mcp.mjs");
/** 应用自己的程序（Electron），按 electron 包记下的位置找；不引 electron 包本身（mcp 不依赖它） */
const electronBinary = path.join(repoRoot, "node_modules", "electron", "dist", readFileSync(path.join(repoRoot, "node_modules", "electron", "path.txt"), "utf8").trim());

const FILES = { "docs/a/b.md": "---\ntitle: 甲文章\n---\n\n讲 goroutine 的调度。\n" };

/** 数据目录用临时的（SOLOLOG_DATA_DIR），不碰应用真正的数据目录 */
async function environment(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return { ...env, SOLOLOG_DATA_DIR: await tempDir("data"), ...extra };
}

async function listAndSearch(command: string, args: string[], env: Record<string, string>) {
  const transport = new StdioClientTransport({ command, args, env, stderr: "pipe" });
  const client = new Client({ name: "sololog-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
    const result = await client.callTool({ name: "search_notes", arguments: { query: "goroutine" } });
    const content = result.content as Array<{ text?: string }>;
    return { tools, text: content.map((item) => item.text ?? "").join("\n") };
  } finally {
    await client.close();
  }
}

describe("M-1 标准输入输出（docs/architecture.md 第 8 节）", () => {
  beforeAll(() => {
    // 打一次单文件（esbuild，一秒左右）
    const result = spawnSync(process.execPath, [path.join(packageRoot, "build.mjs")], { encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
  }, 60_000);

  it("M-1 源码用 Node 跑：登记、调用工具；--read-only 只有读的四个", async () => {
    const vault = await makeVault(FILES);
    const full = await listAndSearch(process.execPath, [mainSource, "--vault", vault], await environment());
    expect(full.tools).toEqual(["create_note", "list_tree", "read_guide", "read_note", "search_notes", "update_note"]);
    expect(full.text).toContain("路径：a/b.md");
    const readOnly = await listAndSearch(process.execPath, [mainSource, "--vault", vault, "--read-only"], await environment());
    expect(readOnly.tools).toEqual(["list_tree", "read_guide", "read_note", "search_notes"]);
  }, 60_000);

  it("M-1 打出来的单文件用应用的 Electron 以 Node 方式跑（安装包里就是这样跑的）", async () => {
    const vault = await makeVault(FILES);
    const result = await listAndSearch(electronBinary, [bundle, "--vault", vault], await environment({ ELECTRON_RUN_AS_NODE: "1" }));
    expect(result.tools).toHaveLength(6);
    expect(result.text).toContain("路径：a/b.md");
  }, 60_000);

  it("M-1 标准输入关了就自己收尾退出（退出码 0）；标准输出只有协议的消息", async () => {
    const vault = await makeVault(FILES);
    const child = spawn(process.execPath, [mainSource, "--vault", vault], { env: await environment(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    const answered = new Promise<void>((resolve) => {
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
        if (stdout.includes('"id":1')) {
          resolve();
        }
      });
    });
    const initialize = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sololog-test", version: "1.0.0" } },
    };
    child.stdin.write(`${JSON.stringify(initialize)}\n`);
    await answered;
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    child.stdin.end();
    expect(await exited).toBe(0);
    // 每一行都是 JSON-RPC 的消息（日志写在标准错误里）
    for (const line of stdout.split("\n").filter(Boolean)) {
      expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
    }
  }, 60_000);

  it("M-1 用不了内容仓库、参数不对时说明原因，退出码 1", async () => {
    const env = await environment();
    const missing = spawnSync(process.execPath, [mainSource, "--vault", path.join(await tempDir("nothing"), "没有")], { env, encoding: "utf8" });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("用不了内容仓库");
    expect(missing.stdout).toBe("");
    const bad = spawnSync(process.execPath, [mainSource, "--vualt", "x"], { env, encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("用法：sololog-mcp");
    // 没给 --vault、设置里也没有
    const none = spawnSync(process.execPath, [mainSource], { env, encoding: "utf8" });
    expect(none.status).toBe(1);
    expect(none.stderr).toContain("--vault");
    // --vault 给了但是空的（配置里用了没设的变量）：报错，不悄悄用设置里的仓库（M5 核查）
    const empty = spawnSync(process.execPath, [mainSource, "--vault", ""], { env, encoding: "utf8" });
    expect(empty.status).toBe(1);
    expect(empty.stderr).toContain("--vault 的值是空的");
  }, 60_000);

  it("M-5 两个 MCP 进程带同一个版本号同时改同一篇：只有一个成功，另一个报版本号已变（跨进程的写锁，M5 复核）", async () => {
    const vault = await makeVault(FILES);
    const connectOne = async () => {
      const transport = new StdioClientTransport({ command: process.execPath, args: [mainSource, "--vault", vault], env: await environment(), stderr: "pipe" });
      const client = new Client({ name: "sololog-test", version: "1.0.0" });
      await client.connect(transport);
      return client;
    };
    const [first, second] = await Promise.all([connectOne(), connectOne()]);
    try {
      for (let round = 0; round < 8; round += 1) {
        const read = await first.callTool({ name: "read_note", arguments: { path: "a/b.md" } });
        const version = /版本号：(\S+)/.exec((read.content as Array<{ text?: string }>)[0]?.text ?? "")?.[1] ?? "";
        const results = await Promise.all(
          [first, second].map((client, index) =>
            client.callTool({ name: "update_note", arguments: { path: "a/b.md", version, body: `第 ${round} 轮，第 ${index} 个\n` } }),
          ),
        );
        expect(results.filter((result) => result.isError !== true)).toHaveLength(1);
        expect((results.find((result) => result.isError === true)?.content as Array<{ text?: string }>)[0]?.text).toContain("版本号已变");
      }
    } finally {
      await first.close();
      await second.close();
    }
  }, 120_000);

  it("M-1 --vault 可以是相对路径（按当前目录算）", async () => {
    const vault = await makeVault(FILES);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [mainSource, "--vault", path.basename(vault)],
      cwd: path.dirname(vault),
      env: await environment(),
      stderr: "pipe",
    });
    const client = new Client({ name: "sololog-test", version: "1.0.0" });
    await client.connect(transport);
    try {
      const result = await client.callTool({ name: "list_tree", arguments: {} });
      expect((result.content as Array<{ text?: string }>)[0]?.text).toContain("a/b.md");
    } finally {
      await client.close();
    }
  }, 60_000);

  it("M-1 索引还在建（在 worker 线程里）时关标准输入：马上退出，协议的消息不被建索引卡住（M5 核查）", async () => {
    const files: Record<string, string> = { "docs/a/_index.md": "---\ntitle: A\n---\n" };
    for (let index = 0; index < 1500; index += 1) {
      files[`docs/a/n${index}.md`] = `---\ntitle: 第 ${index} 篇\n---\n\n${"区块链的共识算法和分布式系统的一致性。".repeat(40)}\n`;
    }
    const vault = await makeVault(files);
    const transport = new StdioClientTransport({ command: process.execPath, args: [mainSource, "--vault", vault], env: await environment(), stderr: "pipe" });
    const client = new Client({ name: "sololog-test", version: "1.0.0" });
    await client.connect(transport);
    // 建索引期间工具照样马上应答
    let started = performance.now();
    await client.callTool({ name: "list_tree", arguments: { dir: "a" } });
    expect(performance.now() - started).toBeLessThan(2_000);
    const pid = transport.pid;
    started = performance.now();
    await client.close();
    // 进程真的退出了（close 不等进程）：最多等 3 秒
    let alive = true;
    while (alive && performance.now() - started < 3_000) {
      try {
        process.kill(pid ?? -1, 0);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  }, 120_000);
});
