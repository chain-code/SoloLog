import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { mcpRights, mcpTools } from "../../src/contract/mcp.ts";
import { createMcpAccess } from "../../src/workspace/access.ts";
import { silentLogger } from "../../src/logger.ts";
import { VaultSession } from "../../src/vault/session.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const rights = { name: "本机编辑器", read: ["article" as const], includePrivate: false, capture: false, write: false, publish: false };
async function fixture() {
  const sourceId = randomUUID();
  const root = await makeVault({ ".solobase/format.json": JSON.stringify({ version: 1, sourceId }) });
  const dataDir = await tempDir();
  let binding = randomUUID();
  const options = { dataDir, root: () => root, binding: () => binding, external: false, session: new VaultSession(silentLogger, false, () => {}) };
  const app = createMcpAccess(options);
  const client = createMcpAccess({ ...options, external: true });
  const key = { sourceId, binding };
  const migrate = () => app.migrate({ ...key, confirmed: true, legacy: "已核实并停用旧客户端和自动化" });
  return { app, client, root, dataDir, key, migrate, reset: () => { binding = randomUUID(); } };
}

it("MCP-01 旧六项与只读四项保留，确认迁移后已打开的旧会话也失效", async () => {
  const { app, client, key, migrate } = await fixture();
  const old = client.connect({ readOnly: false });
  const grant = await old();
  expect(grant.tools).toHaveLength(6);
  expect(grant.includePrivate).toBe(true);
  expect((await client.connect({ readOnly: true })()).includePrivate).toBe(false);
  expect((await client.connect({ readOnly: true })()).tools).toHaveLength(4);
  expect((await app.view()).managed).toBe(false);
  await expect(client.migrate({ ...key, legacy: "已停用", confirmed: true })).rejects.toThrow();
  await expect(app.migrate({ ...key, legacy: "", confirmed: true })).rejects.toThrow();
  await migrate();
  await expect(grant.verify()).rejects.toThrow();
  const denied = await old();
  expect(denied.tools).toEqual([]);
  await expect(denied.verify()).rejects.toThrow();
  expect((await app.view()).managed).toBe(true);
  await expect(migrate()).rejects.toThrow();
});

it("MCP-01 面板和实际登记使用同一份工具上限，拒绝无读取的文章写，以及无写权的改公开", () => {
  expect(mcpTools(rights)).toHaveLength(7);
  expect(mcpTools({ ...rights, capture: true, write: true })).toHaveLength(11);
  expect(mcpRights.safeParse({ ...rights, read: [], write: true, capture: true }).success).toBe(false);
  expect(mcpRights.safeParse({ ...rights, publish: true }).success).toBe(false);
  expect(mcpRights.safeParse({ ...rights, read: [] }).success).toBe(false);
  expect(mcpRights.safeParse({ ...rights, read: [], memory: "codex" }).success).toBe(false);
  expect(mcpRights.safeParse({ ...rights, memory: "codex" }).success).toBe(false);
});

it("MCP-01 非宿主、不同仓库和已取消请求不能签发临时凭据，关窗撤销仍未结束的授权", async () => {
  const { app, client, root } = await fixture();
  const controller = new AbortController();
  await expect(client.turn(root, "外部", controller.signal)).rejects.toThrow();
  await expect(app.turn(root + "-other", "外部", controller.signal)).rejects.toThrow();
  const lease = await app.turn(root, "本轮", controller.signal);
  const open = client.connect({ readOnly: true, token: lease.env.SOLOBASE_MCP_TOKEN });
  expect((await open()).includePrivate).toBe(true);
  await app.close();
  expect((await open()).tools).toEqual([]);
  controller.abort();
  await expect(app.turn(root, "下一轮", controller.signal)).rejects.toThrow();
});

it("MCP-01 本机只显示当前权限，未授权客户端没有工具，仍可撤销或重新授权", async () => {
  const { app, client, key, migrate, dataDir } = await fixture();
  await migrate();
  const first = await app.register({ ...key, rights });
  const second = await app.register({ ...key, rights: { ...rights, name: "待核对" } });
  const file = path.join(dataDir, "mcp", key.sourceId + ".json");
  const record = JSON.parse(await readFile(file, "utf8"));
  record.clients[0].rights.memory = "codex";
  record.clients[1].rights.read = [];
  await writeFile(file, JSON.stringify(record));

  const { clients } = await app.view();
  expect(clients[0].rights).toEqual(rights);
  expect(clients[1].tools).toEqual([]);
  const open = (token: string) => client.connect({ token, readOnly: false })();
  expect((await open(first.token)).tools).toEqual(mcpTools(rights));
  expect((await open(second.token)).tools).toEqual([]);
  await app.change({ ...key, id: second.id, rights });
  expect((await open(second.token)).tools).toEqual(mcpTools(rights));
  await app.revoke({ ...key, id: first.id });
  expect((await open(first.token)).tools).toEqual([]);
});

it("MCP-01 本机授权损坏时不降级为旧入口，密钥不进入响应", async () => {
  const { app, client, key, migrate, dataDir } = await fixture();
  await migrate();
  await app.register({ ...key, rights });
  await writeFile(path.join(dataDir, "mcp", key.sourceId + ".json"), "invalid-credential");
  await expect(app.view()).rejects.toThrow("无法核实");
  await expect(client.connect({ readOnly: false })()).rejects.toThrow("无法核实");
  await expect(client.view()).rejects.toThrow();
  expect(() => app.checkOutput("token=fixture-only")).toThrow("凭据");
  expect(() => app.checkOutput("读文章")).not.toThrow();
});

it("MCP-01 登记只存摘要，调权、重试和撤权在每次调用中生效", async () => {
  const { app, client, key, migrate, dataDir } = await fixture();
  await expect(app.register({ ...key, rights })).rejects.toThrow();
  await migrate();
  const { token, id } = await app.register({ ...key, rights });
  expect(JSON.stringify(await app.view())).not.toContain(token);
  expect(await readFile(path.join(dataDir, "mcp", key.sourceId + ".json"), "utf8")).not.toContain(token);
  const open = client.connect({ token, readOnly: false });
  const first = await open();
  expect(first.tools).toHaveLength(7);
  expect(first.includePrivate).toBe(false);
  await app.change({ ...key, id, rights: { ...rights, includePrivate: true, capture: true, write: true, publish: true } });
  await expect(first.verify()).rejects.toThrow();
  const second = await open();
  expect(second.tools).toHaveLength(11);
  const limited = await client.connect({ token, readOnly: true })();
  expect(limited.tools).toHaveLength(4);
  expect(limited).toMatchObject({ capture: false, write: false, publish: false });
  await app.revoke({ ...key, id });
  expect((await open()).tools).toEqual([]);
  await expect(second.verify()).rejects.toThrow();
  await expect(app.change({ ...key, id, rights })).rejects.toThrow();
  expect((await app.view()).clients).toEqual([]);
});

it("MCP-01 换机重新核实凭据以前，不沿用原登记的文章写和投递权限", async () => {
  const { app, key, root, migrate } = await fixture();
  await migrate();
  const { id, token } = await app.register({ ...key, rights: { ...rights, write: true, capture: true } });
  const moved = createMcpAccess({
    dataDir: await tempDir(), root: () => root, binding: () => key.binding, external: false,
    session: new VaultSession(silentLogger, false, () => {}),
  });
  const open = moved.connect({ token, readOnly: false });
  expect((await open()).tools).toEqual([]);
  expect((await moved.connect({ readOnly: false })()).tools).toEqual([]);
  const fresh = await moved.register({ ...key, rights, originalToken: token });
  expect(fresh.id).toBe(id);
  expect((await open()).tools).toHaveLength(7);
  const another = await moved.register({ ...key, rights });
  expect(another.id).not.toBe(id);
  await expect(moved.register({ ...key, rights, originalToken: token })).rejects.toThrow("已登记");
});

it("MCP-01 伪造启动参数、切换代次、调换资料源均不能拿旧权限", async () => {
  const { app, client, key, migrate, root, reset } = await fixture();
  expect((await client.connect({ token: "fake", readOnly: false })()).tools).toEqual([]);
  await migrate();
  const { token } = await app.register({ ...key, rights: { ...rights, read: [], capture: true } });
  const open = client.connect({ token, readOnly: false });
  expect((await open()).tools).toEqual(["capture_asset", "get_capture_status"]);
  expect((await client.connect({ token, readOnly: true })()).tools).toEqual([]);
  reset();
  await expect(app.register({ ...key, rights })).rejects.toThrow();
  expect((await open()).tools).toEqual([]);
  const changed = JSON.stringify({ version: 1, sourceId: randomUUID() });
  await writeFile(path.join(root, ".solobase/format.json"), changed);
  await expect(client.connect({ token, readOnly: false })()).rejects.toThrow("标记");
  await writeFile(path.join(root, ".solobase/mcp.json"), changed);
  expect((await client.connect({ token, readOnly: false })()).tools).toEqual([]);
});

it("MCP-01 迟到的迁移指令无效，标记丢失时本机授权不回退到默认值", async () => {
  const { app, key, root, migrate } = await fixture();
  await expect(app.migrate({ ...key, binding: randomUUID(), confirmed: true, legacy: "旧登记" })).rejects.toThrow("授权");
  await migrate();
  await app.register({ ...key, rights });
  await unlink(path.join(root, ".solobase/mcp.json"));
  await expect(app.view()).rejects.toThrow("标记缺失");
});

it("MCP-01 助手限本轮、仅四项，停止或超时后即使伪造只读也拿不到权限", async () => {
  const { app, root, client, migrate } = await fixture();
  await migrate();
  const controller = new AbortController();
  vi.useFakeTimers({ toFake: ["Date"] });
  const lease = await app.turn(root, "round", controller.signal);
  const token = lease.env.SOLOBASE_MCP_TOKEN;
  const open = client.connect({ readOnly: true, token });
  expect((await open()).tools).toHaveLength(4);
  expect((await open()).includePrivate).toBe(true);
  expect((await client.connect({ readOnly: false, token })()).tools).toEqual([]);
  expect((await client.connect({ readOnly: true })()).tools).toEqual([]);
  try {
    vi.setSystemTime(Date.now() + 15 * 60_000);
    expect((await open()).tools).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
  controller.abort();
  await lease.close();
  expect((await open()).tools).toEqual([]);
});
