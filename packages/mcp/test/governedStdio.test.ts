import { randomUUID } from "node:crypto";
import { cp, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createCore, silentLogger } from "@sololog/core";
import { afterEach, expect, it } from "vitest";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function launch(root: string, dataDir: string, token: string, readOnly = false) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.resolve(import.meta.dirname, "../src/main.ts"), "--vault", root, ...(readOnly ? ["--read-only"] : [])],
    env: { SOLOLOG_DATA_DIR: dataDir, SOLOBASE_MCP_TOKEN: token }, stderr: "pipe",
  });
  const client = new Client({ name: "editor", version: "1.0.0" });
  await client.connect(transport);
  return {
    list: async () => (await client.listTools()).tools.map(tool => tool.name),
    async call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as Array<{text: string}>;
      return { text: content[0].text, error: result.isError === true };
    },
    close: () => client.close(),
  };
}

async function fixture() {
  const dataDir = await tempDir();
  const sourceId = randomUUID();
  const root = await makeVault({
    ".solobase/format.json": JSON.stringify({ version: 1, sourceId }),
    "docs/a.md": "---\ntitle: 只给本人\ndraft: true\n---\n私有资料",
  });
  const app = await createCore({ dataDir, vaultPath: root, mode: "test", logger: silentLogger, watch: false, index: false });
  const { binding } = await app.mcp.view();
  const key = { binding, sourceId };
  await app.mcp.migrate({ ...key, legacy: "已停用旧会话", confirmed: true });
  const issue = (name: string) => app.mcp.register({ ...key, rights: { name, read: [], capture: true, write: false, includePrivate: false, publish: false } });
  return { root, dataDir, issue, app, key };
}

it("MCP-03 两进程同登记同步投递仅有一份，重启查原结果，其他登记和伪造入参不能越权", { timeout: 60000 }, async () => {
  const { app, issue, dataDir, root, key } = await fixture();
  const registration = await issue("测试项目");
  const clients: Awaited<ReturnType<typeof launch>>[] = [];
  try {
    clients.push(await launch(root, dataDir, registration.token));
    clients.push(await launch(root, dataDir, registration.token));
    const [first, second] = clients;
    expect((await first.list()).sort()).toEqual(["capture_asset", "get_capture_status"]);
    const input = { requestId: "test-1", type: "tool", title: "操作说明", content: "只收录说明，不读取原件" };
    const receipts = await Promise.all([first.call("capture_asset", input), second.call("capture_asset", input)]);
    expect(receipts[0].error, receipts[0].text).toBe(false);
    expect(receipts[0].text).toBe(receipts[1].text);
    const { draftId } = JSON.parse(receipts[0].text);
    expect(await readdir(path.join(root, "inbox"))).toEqual([draftId]);
    const request = { requestId: input.requestId };
    expect((await first.call("capture_asset", { ...input, content: "修改" })).error).toBe(true);
    expect((await first.call("capture_asset", { ...input, filePath: "docs/a.md" })).error).toBe(true);
    expect((await first.call("read_note", { path: "a.md" })).error).toBe(true);
    await first.close();
    clients.shift();
    clients.push(await launch(root, dataDir, registration.token));
    expect((await clients[1].call("get_capture_status", request)).text).toEqual(receipts[0].text);
    const other = await issue("其他登记");
    clients.push(await launch(root, dataDir, other.token));
    expect(JSON.parse((await clients[2].call("get_capture_status", request)).text)).toEqual({ status: "unknown" });
    await app.mcp.revoke({ ...key, id: registration.id });
    expect(await second.list()).toEqual([]);
    expect((await second.call("capture_asset", input)).error).toBe(true);
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await app.close();
  }
});

it("MCP-01 应用签发的只读连接只在当前轮可读私有文章，伪造命令和结束后复用都失败", { timeout: 60000 }, async () => {
  const { app, dataDir, root } = await fixture();
  const controller = new AbortController();
  const lease = await app.mcp.turn(root, "stream", controller.signal);
  const current = await launch(root, dataDir, lease.env.SOLOBASE_MCP_TOKEN, true);
  const fake = await launch(root, dataDir, "unknown", true);
  try {
    expect(await current.list()).toHaveLength(4);
    expect((await current.call("read_note", { path: "a.md" })).text).toContain("私有资料");
    expect(await fake.list()).toEqual([]);
    await lease.close();
    expect(await current.list()).toEqual([]);
    expect((await current.call("read_note", { path: "a.md" })).error).toBe(true);
  } finally {
    await Promise.all([current.close(), fake.close(), app.close()]);
  }
});

it("MCP-01 MCP-03 换机只取回治理标记与回执，必须本人重新授权并核实原凭据才查到同一结果", { timeout: 60000 }, async () => {
  const { app, root, issue, key, dataDir } = await fixture();
  const registration = await issue("原客户端");
  const input = { type: "article" as const, requestId: "copy-1", title: "新稿", content: "初始内容" };
  const sender = await launch(root, dataDir, registration.token);
  try {
    const received = await sender.call("capture_asset", input);
    expect(received.error).toBe(false);
    const duplicate = await tempDir();
    await cp(root, duplicate, { recursive: true });
    const marker = JSON.parse(await readFile(path.join(duplicate, ".solobase/mcp.json"), "utf8"));
    expect(marker).toEqual({ version: 1, sourceId: key.sourceId });
    const options = { dataDir: await tempDir(), vaultPath: duplicate, logger: silentLogger, watch: false, index: false };
    const moved = await createCore({ ...options, mode: "test" });
    const service = await createCore({ ...options, mode: "mcp" });
    try {
      const { binding, clients, managed, sourceId } = await moved.mcp.view();
      expect(clients).toEqual([]);
      expect(managed).toBe(true);
      expect((await service.mcp.connect({ readOnly: false })()).tools).toEqual([]);
      const connection = service.mcp.connect({ readOnly: false, token: registration.token });
      expect((await connection()).tools).toEqual([]);
      const rights = { name: "新本机", read: [], capture: true, includePrivate: false, publish: false, write: false };
      const restored = await moved.mcp.register({ sourceId, binding, rights, originalToken: registration.token });
      expect(restored.id).toEqual(registration.id);
      await expect(moved.mcp.register({ sourceId, binding, rights, originalToken: registration.token })).rejects.toThrow("已登记");
      expect(await service.assets.capture(await connection(), input)).toEqual(JSON.parse(received.text));
      expect(await readdir(path.join(duplicate, "inbox"))).toHaveLength(1);
    } finally {
      await Promise.all([moved.close(), service.close()]);
    }
  } finally {
    await Promise.all([app.close(), sender.close()]);
  }
});
