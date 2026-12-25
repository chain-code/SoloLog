import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { createCore } from "../../src/context.ts";
import { History } from "../../src/library/history/service.ts";
import { resources } from "../../src/library/resources.ts";
import { createLibrary } from "../../src/library/application/service.ts";
import { relationIndex } from "../../src/library/relations/service.ts";
import { silentLogger } from "../../src/logger.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

const binding = randomUUID();
const from = { binding, ref: { type:"article" as const, id:"path:a.md" } };
const to = { binding, ref: { type:"article" as const, id:"path:b.md" } };
const format = () => JSON.stringify({ version:1, sourceId:randomUUID() });
const sample = () => makeVault({
  "docs/a.md":"[乙](b.md)",
  "docs/b.md":"---\ntitle: 乙\n---\n",
  ".solobase/format.json":format(),
});

function library(root: () => string, version?: () => number | undefined) {
  return createLibrary((_,run) => run(new WorkspaceFiles(root(),()=>{}),""),
    {}, async () => { throw new Error("此测试只读"); }, new History(),async () => [],undefined,version);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTempDirs();
});

it("LINK-01 同代次从不同资料看出入链，不重读正文，不让使用者改坏索引", async () => {
  const root = await sample();
  const { links } = library(() => root,() => 0);
  const first = await links(from);
  expect(first).toMatchObject([{ kind:"body", incoming:false, title:"乙", target:to.ref, missing:false }]);
  first[0].target.id = "已修改";
  const read = vi.spyOn(fs,"readFile");
  expect(await links(to)).toMatchObject([{ incoming:true, target:from.ref }]);
  expect(await links(from)).toMatchObject([{ incoming:false, target:to.ref }]);
  await expect(links({ binding, ref:{type:"tool",id:to.ref.id} })).rejects.toThrow(/失效/);
  expect(read.mock.calls.filter(([file]) => String(file).endsWith(".md"))).toHaveLength(0);
});

it("LINK-01 未启用监听时每次读最新正文，忽略损坏的链接编码", async () => {
  const root = await sample();
  const { links } = library(() => root);
  expect(await links(from)).toHaveLength(1);
  await writeFiles(root,{ "docs/a.md":"[无效](%E0)" });
  expect(await links(from)).toEqual([]);
});

it("LINK-01 同名地址不猜目标，规范路径对应唯一资料才返回双向边", async () => {
  const root = await makeVault({ "docs/a.md":"[同名](/tools/图-例/)\n[唯一](/bookmarks/图-例/)\n[未知库](/Bookmarks/图-例/)" });
  const files = new WorkspaceFiles(root,()=>{});
  const [article] = await resources(files);
  const tool = { ...article,type:"tool" as const,id:randomUUID(),title:"图 例" };
  const bookmark = { ...tool,type:"bookmark" as const };
  const duplicate = { ...tool,id:randomUUID(),title:"图-例" };
  const lookup = await relationIndex(files,[article,tool,bookmark,duplicate]);
  expect(lookup(article)).toMatchObject([{ incoming:false,target:{type:"bookmark",id:bookmark.id} }]);
  expect(lookup(bookmark)).toMatchObject([{ incoming:true,target:from.ref }]);
  expect(lookup(tool)).toEqual([]);
  expect(lookup(duplicate)).toEqual([]);
  const damaged = await relationIndex(files,[article,{ ...bookmark,version:"" }]);
  expect(damaged(article)).toMatchObject([{ missing:true }]);
  expect(() => damaged(bookmark)).toThrow(/失效/);
});

it("LINK-01 切目录、换绑定、换来源或监听失效时不复用上次结果", async () => {
  let root = await sample();
  let version: number | undefined = 0;
  const { links } = library(() => root,() => version);
  expect(await links(from)).toHaveLength(1);
  const next = { ...from,binding:randomUUID() };
  await writeFiles(root,{ "docs/a.md":"已移除" });
  expect(await links(next)).toEqual([]);
  await writeFiles(root,{ "docs/a.md":"[乙](b.md)", ".solobase/format.json":format() });
  expect(await links(next)).toHaveLength(1);
  const checkout = await makeVault({ "docs/a.md":"新库" });
  await fs.cp(root+"/.solobase",checkout+"/.solobase",{ recursive:true });
  root = checkout;
  expect(await links(next)).toEqual([]);
  version++;
  await writeFiles(root,{ "docs/a.md":"[自身](a.md)" });
  expect(await links(next)).toMatchObject([{ incoming:true,target:from.ref }]);
  version = undefined;
  await writeFiles(root,{ "docs/a.md":"已断开" });
  expect(await links(next)).toEqual([]);
  await writeFiles(root,{ "docs/a.md":"[自身](a.md)" });
  expect(await links(next)).toHaveLength(1);
});

it("LINK-01 查询中才收到变化通知，重查一次返回新内容", async () => {
  const root = await sample();
  const revision = vi.fn(() => 1);
  const { links } = library(() => root,revision);
  expect(await links(from)).toMatchObject([{ title:"乙" }]);
  await writeFiles(root,{ "docs/b.md":"---\ntitle: 新标题\n---\n" });
  revision.mockReturnValueOnce(1).mockReturnValue(2);
  expect(await links(from)).toMatchObject([{ title:"新标题" }]);
});

it("LINK-01 查询中持续变化，不返回过期标题，不把失败的扫描当作有效索引", async () => {
  const root = await sample();
  const revision = vi.fn(() => 3).mockReturnValueOnce(1).mockReturnValueOnce(2);
  const { links } = library(() => root,revision);
  await expect(links(from)).rejects.toThrow(/变化/);
  await writeFiles(root,{ "docs/b.md":"---\ntitle: 已更新\ndraft: true\n---\n" });
  expect(await links(from)).toMatchObject([{ title:"已更新" }]);
});

it("LINK-01 监听在读取期间关闭，拒绝返回先前代次的标题", async () => {
  const root = await sample();
  const revision = vi.fn<() => number | undefined>(() => undefined).mockReturnValueOnce(1);
  await expect(library(() => root,revision).links(from)).rejects.toThrow(/变化/);
});

it("LINK-01 桌面监听可用时只扫一次，外部改名与私有变化、本机改文及手工边使关联更新", async () => {
  const root = await sample();
  const core = await createCore({ vaultPath:root,mode:"test",watch:true,dataDir:await tempDir(),logger:silentLogger });
  try {
    const { binding } = await core.workspace.list();
    const source = { ...from,binding };
    const target = { ...to,binding };
    const { links,link,unlink } = core.library;
    const read = vi.spyOn(fs,"readFile");
    await vi.waitFor(async () => {
      expect(await links(source)).toMatchObject([{ title:"乙" }]);
      read.mockClear();
      expect(await links(target)).toMatchObject([{ incoming:true }]);
      expect(read.mock.calls.filter(([file]) => String(file).endsWith(".md"))).toHaveLength(0);
    },{ timeout:3000 });
    const changed = vi.fn();
    core.events.on("vault.changed",changed);
    await writeFiles(root,{ "docs/b.md":"---\ntitle: 私有新标题\ndraft: true\n---\n" });
    await vi.waitFor(() => expect(changed).toHaveBeenCalled(),{ timeout:3000 });
    expect(await links(source)).toMatchObject([{ title:"私有新标题" }]);
    const doc = await core.vault.readDoc("a.md");
    await core.vault.saveDoc("a.md","已删除正文引用",doc.version);
    expect(await links(target)).toEqual([]);
    await link({ ...source,target:target.ref,reason:"手工记录" });
    const result = await links(target);
    expect(result).toMatchObject([{ kind:"manual",incoming:true,reason:"手工记录" }]);
    await unlink({ ...target,id:result[0].id! });
    expect(await links(source)).toEqual([]);
  } finally {
    await core.close();
  }
});
