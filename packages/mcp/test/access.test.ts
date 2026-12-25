import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { createCore, type McpRights, silentLogger } from "@sololog/core";
import { afterEach, expect, it } from "vitest";
import { createServer } from "../src/server.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

const rights: McpRights = { name: "本机项目", read: ["article"], includePrivate: false, capture: false, write: true, publish: false };
const files = {
  "docs/private/_index.md": "---\ntitle: 私密父目录\ndraft: true\n---\n",
  "docs/private/visible.md": "---\ntitle: 共同词隐藏标题\n---\n内容",
  "docs/public/a.md": "---\ntitle: 公开文章\n---\n共同词",
  "docs/public/secret.md": "---\ntitle: 共同词机密\ndraft: true\n---\n机密正文",
};

async function fixture(initial: McpRights = rights, readOnly = false, extra:Record<string,string> = {}) {
  const dataDir = await tempDir();
  const sourceId = randomUUID();
  const root = await makeVault({ ...files, ...extra, ".solobase/format.json": JSON.stringify({ version: 1, sourceId }) });
  const options = { dataDir, vaultPath: root, logger: silentLogger, watch: false };
  const app = await createCore({ ...options, mode: "test", index: false });
  const core = await createCore({ ...options, mode: "mcp", index: true });
  const { binding } = await app.mcp.view();
  const key = { sourceId, binding };
  await app.mcp.migrate({ ...key, confirmed: true, legacy: "已停用旧命令" });
  const { token, id } = await app.mcp.register({ ...key, rights: initial });
  const server = createServer(core, { token, readOnly, version: "test" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "伪造助手名", version: "1.0.0" });
  await client.connect(a);
  return {
    root, key, id, app, core, current: core.mcp.connect({ token, readOnly }),
    list: async () => (await client.listTools()).tools.map(item => item.name),
    tools: async () => (await client.listTools()).tools,
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as Array<{ text: string }>;
      return { text: content.map(item => item.text).join("\n"), error: result.isError === true };
    },
    async close() {
      await client.close();
      await server.close();
      await Promise.all([app.close(), core.close()]);
    },
  };
}

it("MEM-06 已登记的资料客户端也不能调用记忆工具", async () => {
  const { list, call, app, key, id, close } = await fixture();
  try {
    expect(await list()).toContain("read_note");
    for (const name of ["recall_memory","remember_preference"]) {
      expect(await list()).not.toContain(name);
      await expect(call(name)).rejects.toThrow();
    }
    await app.mcp.revoke({...key,id});
    expect(await list()).toEqual([]);
  } finally {await close();}
});

it("MCP-01 已打开会话每次列工具和直接调用复验，撤权立即生效", async () => {
  const { app, id, key, list, call, close } = await fixture();
  try {
    expect((await list()).sort()).toEqual(["create_note", "list_relations", "list_tree", "read_asset", "read_guide", "read_note", "search_assets", "search_notes", "update_note"]);
    await app.mcp.change({ ...key, id, rights: { ...rights, read: ["skill"], write: false } });
    expect((await list()).sort()).toEqual(["list_relations", "read_asset", "search_assets"]);
    expect((await call("read_note", { path: "public/a.md" })).error).toBe(true);
    await app.mcp.revoke({ ...key, id });
    expect(await list()).toEqual([]);
    expect((await call("list_tree")).error).toBe(true);
  } finally { await close(); }
});

it("MCP-02 先按私有祖先与自身过滤再排名截断，不能通过版本冲突和同名错误窥探", async () => {
  const { call, close } = await fixture();
  try {
    const tree = await call("list_tree");
    expect(tree.text).toContain("公开文章");
    expect(tree.text).not.toMatch(/私密父目录|机密|隐藏标题/);
    const hits = await call("search_notes", { query: "共同词", limit: 1 });
    expect(hits.text).toContain("公开文章");
    for (const key of ["private/visible.md", "public/secret.md"]) {
      for (const result of [await call("read_note", { path: key }), await call("update_note", { path: key, body: "尝试覆盖", version: "old" })]) {
        expect(result.error).toBe(true);
        expect(result.text).not.toMatch(/机密|隐藏标题|版本号/);
      }
    }
    const duplicate = await call("create_note", { dir: "public", title: "secret", body: "误提交" });
    expect(duplicate.error).toBe(true);
    expect(duplicate.text).not.toMatch(/secret.md|机密/);
  } finally { await close(); }
});

it("MCP-02 公开搜索摘要不返回私有链接中的标题", async()=>{
  const {call,close}=await fixture(rights,true,{"docs/public/links.md":"可见词 [机密标题](secret.md)"});
  try {
    const hits=await call("search_notes",{query:"可见词"});
    expect(hits.text).toContain("links.md");
    expect(hits.text).not.toContain("机密标题");
    expect((await call("search_notes",{query:"机密标题"})).text).not.toContain("links.md");
  } finally { await close(); }
});

it("MCP-02 新旧读取随登记核对私有根与私有目标链接", async () => {
  const {call,close,root,app,key,id,core,current}=await fixture();
  try {
    const target="public/a.md";
    const ref={type:"article",id:"path:"+target};
    await writeFile(path.join(root,"docs",target),"可见词 [机密标题](secret.md) [第三方](https://example.com/)");
    for(const result of [await call("read_note",{path:target}),await call("read_asset",{ref})]) {
      expect(result.text).toContain("第三方");
      expect(result.text).not.toMatch(/机密标题|secret\.md/);
    }
    await writeFile(path.join(root,"docs/_index.md"),"---\ndraft: true\n---\n");
    await expect(core.mcpNotes.create(await current(),"","根目录稿件",{body:"不应写入"})).rejects.toThrow("未找到可读取");
    for (const result of [await call("list_tree"),await call("search_notes",{query:"共同词"}),
      await call("search_assets",{query:"可见词"})]) expect(result.text).not.toMatch(/可见词|公开文章|public\/a/);
    for(const result of [await call("read_note",{path:target}),await call("read_asset",{ref})]) expect(result.error).toBe(true);
    await app.mcp.change({...key,id,rights:{...rights,includePrivate:true}});
    for(const result of [await call("read_note",{path:target}),await call("read_asset",{ref})]) expect(result.text).toContain("机密标题");
    expect((await call("search_notes",{query:"机密正文"})).text).toContain("secret.md");
  } finally { await close(); }
});

it("MCP-02 显式改公开缺权整次拒绝，正文可单改，默认新建私有", async () => {
  const { call, close, app, id, key, root } = await fixture();
  try {
    const target = "public/a.md";
    const read = await call("read_note", { path: target });
    const version = /版本号：(\S+)/.exec(read.text)?.[1];
    const input = { path: target, version, body: "正文已改" };
    const blocked = await call("update_note", { ...input, private: false });
    expect(blocked.error).toBe(true);
    expect(blocked.text).toContain("改为公开");
    expect(await readFile(path.join(root, "docs", target), "utf8")).not.toContain("正文已改");
    expect((await call("update_note", input)).error).toBe(false);
    const add = { dir: "public", title: "新稿", body: "原始内容" };
    expect((await call("create_note", { ...add, private: false })).error).toBe(true);
    expect((await call("create_note", add)).text).toContain("私有：是");
    await app.mcp.change({ ...key, id, rights: { ...rights, includePrivate: true, publish: true } });
    expect((await call("read_note", { path: "private/visible.md" })).text).toContain("隐藏标题");
    expect((await call("create_note", { ...add, dir: "private", private: false })).error).toBe(false);
    await writeFile(path.join(root, "docs/private/_index.md"), "---\ntitle: 目录\n---\n");
    await app.mcp.change({ ...key, id, rights });
    expect((await call("read_note", { path: "private/visible.md" })).text).toContain("隐藏标题");
  } finally { await close(); }
});

it("MCP-02 六库查询与关系只返回授权类型和可见对象，不信任直接拼出的引用", async () => {
  const { call, close } = await fixture();
  try {
    const listings = await call("search_assets", { query: "公开文章" });
    expect(listings.error, listings.text).toBe(false);
    const [item] = JSON.parse(listings.text);
    const ref = { type: item.type, id: item.id };
    expect((await call("read_asset", { ref })).text).toContain("共同词");
    expect((await call("list_relations", { ref, direction: "outgoing" })).text).toBe("[]");
    expect((await call("search_assets", { query: "共同词", type: "skill" })).error).toBe(true);
    const hidden = await call("read_asset", { ref: { type: "article", id: "path:private/visible.md" } });
    expect(hidden.error).toBe(true);
    expect(hidden.text).not.toContain("隐藏标题");
  } finally { await close(); }
});

it("MCP-02 旧文章和约定中存在疑似凭据时，拒绝返回内容或搜索片段", async () => {
  const { call, close, root } = await fixture();
  try {
    await writeFile(path.join(root, "docs/public/a.md"), "---\ntitle: 公开文章\n---\npassword=fake_sensitive");
    const note = await call("read_note", { path: "public/a.md" });
    expect(note.error).toBe(true);
    expect(note.text).not.toContain("fake_sensitive");
  } finally { await close(); }
});

it("MCP-02 只读启动即使授予投递和全部文章授权仍不超过四项", async () => {
  const { list, close } = await fixture({ ...rights, capture: true, publish: true, includePrivate: true }, true);
  try {
    expect((await list()).sort()).toEqual(["list_tree", "read_guide", "read_note", "search_notes"]);
  } finally { await close(); }
});

it("MCP-02 目录树缓存外的私有祖先、头解析出错以及不可读位置不提供标题和版本", async () => {
  const { call, close, root } = await fixture();
  try {
    expect((await call("list_tree")).text).toContain("公开文章");
    await writeFile(path.join(root, "docs/public/a.md"), "---\ntitle: [\n---\n故障正文");
    expect((await call("read_note", { path: "public/a.md" })).error).toBe(true);
    await writeFile(path.join(root, "docs/public/_index.md"), "---\ntitle: 外部改为私有\ndraft: true\n---\n");
    expect((await call("list_tree")).text).not.toContain("外部改为私有");
    expect((await call("list_tree", { dir: "public" })).error).toBe(true);
    expect((await call("create_note", { dir: "public", title: "新文", body: "尝试" })).error).toBe(true);
  } finally { await close(); }
});

it("MCP-02 新稿省略可见性仍私有，写入前撤权后不产生文件", async () => {
  const { app, key, id, core, root, current, close } = await fixture();
  try {
    const scope = await current();
    const first = await core.mcpNotes.create(scope, "public", "私有新稿", { body: "新文" });
    expect(await readFile(path.join(root, "docs", first.path), "utf8")).toContain("draft: true");
    await expect(core.mcpNotes.create(scope, "private", "未获准位置", {})).rejects.toThrow("未找到可读取");
    await expect(core.mcpNotes.create(scope, "public", "a", {})).rejects.toThrow("同名");
    let checks = 0;
    const verify = async () => {
      if (++checks === 2) await app.mcp.revoke({ ...key, id });
      await scope.verify();
    };
    await expect(core.mcpNotes.create({ ...scope, verify }, "public", "中途撤权", {})).rejects.toThrow("授权已变化");
    await expect(readFile(path.join(root, "docs/public/中途撤权.md"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await close(); }
});

it("MCP-02 旧写入参数按授权拒绝，获准后可显式创建公开文章", async () => {
  const { core, current, root, close } = await fixture({ ...rights, publish: true, includePrivate: true });
  try {
    const scope = await current();
    const first = await core.mcpNotes.create(scope, "public", "公开新稿", { private: false });
    expect(await readFile(path.join(root, "docs", first.path), "utf8")).not.toContain("draft: true");
    expect((await core.mcpNotes.read(scope, "public/secret.md")).props.private).toBe(true);
  } finally { await close(); }
});

it("MCP-01 旧工具列出原协议参数与 SDK 的 JSON Schema 版本，投递标明幂等、无外部作用", async () => {
  const { tools, close } = await fixture({ ...rights, capture: true });
  try {
    const items = await tools();
    const schema = items.find(item => item.name === "update_note")?.inputSchema;
    expect(schema?.$schema).toContain("2020-12");
    expect(schema?.required).toEqual(["path", "version"]);
    expect(Object.keys(schema?.properties ?? {})).toEqual(["path", "version", "body", "title", "private"]);
    expect(items.find(item => item.name === "capture_asset")?.annotations).toMatchObject({
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    expect(items.find(item => item.name === "get_capture_status")?.annotations?.readOnlyHint).toBe(true);
  } finally { await close(); }
});
