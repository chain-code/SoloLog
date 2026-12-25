import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { searchResources, type DraftInput, type ResourceRef } from "../../src/contract/index.ts";
import { silentLogger } from "../../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { resources } from "../../src/library/resources.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";

import { configureRepo, git } from "../gitHelpers.ts";
import { recover } from "../../src/vault/transaction.ts";
import { revise } from "../../src/vault/revision.ts";
import { locationKey } from "../../src/vault/locations.ts";
import { snapshot as publishSnapshot } from "../../src/publish/snapshot.ts";
import { siteInputs } from "../../src/site/collection.ts";
import { githubQuery, readBookmark, snapshot } from "../../src/library/bookmarks/service.ts";
import * as pages from "../../src/library/web.ts";
import { unavailableAi } from "../../src/ai/backend.ts";

const opened: Core[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map(item => item.close()));
  await cleanupTempDirs();
});

it("L-11 WS-07 文库删除预览和条件写绑定当前仓库，切库后旧请求无效", async () => {
  const { core, binding } = await setup();
  const path = "文章";
  const old = randomUUID();
  await expect(core.vault.sectionImpact({path,binding:old})).rejects.toThrow(/切换/);
  const preview = await core.vault.sectionImpact({path,binding});
  expect(preview.resources).toBe(2);
  const input = {path,binding,version:preview.version,action:"delete" as const,confirmed:true as const};
  await expect(core.vault.removeSection({...input,binding:old})).rejects.toThrow(/切换/);
  await expect(core.vault.removeSection(input)).resolves.toEqual({folder:""});
});

it("RES-01 RES-07 工具与收藏以分类及名称落盘，改名和移动保留身份", async () => {
  const { root, scope, library,store } = await setup();
  const savedTool = await store({...draft("tool"),tool});
  const book = await library.bookmark({...scope,folder:"入门/图书",url:"https://example.org/ref",title:"手册"});
  const files = new WorkspaceFiles(root,()=>{});
  expect(await files.packageFiles("tools")).toEqual(["开发/前端/图示/tool.yaml"]);
  expect(await files.packageFiles("bookmarks")).toEqual(["入门/图书/手册.json"]);
  const ref = {type:"bookmark" as const,id:book.id};
  const moved = await library.update({...scope,ref,version:book.version,title:"新手册",folder:"其他"});
  expect(moved.id).toBe(book.id);
  expect(await files.packageFiles("bookmarks")).toEqual(["其他/新手册.json"]);
  const changed = await library.update({...savedTool,folder:"",draft:{...draft("tool","图示二"),tool,id:savedTool.ref.id,folder:""}});
  expect(changed.id).toBe(savedTool.ref.id);
  expect(await files.packageFiles("tools")).toEqual(["图示二/tool.yaml"]);
  expect([...(await verifyInventory(files))]).toEqual(expect.arrayContaining(["bookmarks/其他/新手册.json","tools/图示二/tool.yaml"]));
});

it("WS-07 WEB-01 lifecycle shell visibility search 提升后只公开新层级，私有项和整删目录退出站点",async()=>{
  const {root,scope,library,store}=await setup();
  const files=new WorkspaceFiles(root,()=>{});
  await store({...draft("tool","画板"),tool,private:false,folder:"创作/过渡/白板"});
  await store({...draft("tool","内部"),tool:{...tool,url:"https://example.org/secret"},folder:"创作/过渡/私密"});
  const selected={...scope,type:"tool" as const,folder:"创作/过渡"};
  const site=async()=>siteInputs((await publishSnapshot(files,["tools"])).record.batch);
  expect(JSON.stringify(await site())).toContain("过渡");
  const preview=await library.folderImpact(selected);
  await library.changeFolder({...selected,action:"keep",version:preview.version,confirmed:true});
  const payload=JSON.stringify(await site());
  expect(payload).toContain("画板");
  expect(payload).toContain("白板");
  expect(payload).not.toMatch(/过渡|私密|内部|\.solobase|tool\.yaml|移动到|删除目录/);
  selected.folder="创作";
  const next=await library.folderImpact(selected);
  await library.changeFolder({...selected,action:"delete",version:next.version,confirmed:true});
  expect(JSON.stringify(await site())).not.toMatch(/创作|白板|画板/);
});

it("RES-07 错置的身份索引不能将另一张卡片读作自己的内容",async()=>{
  const {root,scope,library}=await setup();
  const first=await library.bookmark({...scope,url:"https://example.org/first",title:"第一张",folder:"阅读"});
  const next=await library.bookmark({...scope,url:"https://example.org/next",title:"第二张",folder:"阅读"});
  const files=new WorkspaceFiles(root,()=>{});
  const key=locationKey("bookmarks",first.id);
  await files.write(key,(await files.bytes(locationKey("bookmarks",next.id)))!);
  await expect(readBookmark(files,first.id)).rejects.toThrow(/身份|标识/);
});

it("PROJ-06 RES-09 删除前重查项目安装影响，保留安装副本", async () => {
  const { core,store,library,binding } = await setup();
  const item = await store(draft("skill"));
  const { token } = await library.impact(item);
  const directory = await tempDir("project");
  const { ticket } = await core.projects.select(directory);
  const { id:projectId } = await core.projects.bind({ticket,name:"开发工具"});
  const ref = { id:item.ref.id,type:"skill" as const };
  const plan = await core.install.plan({ binding,projectId,ref,client:"claude" });
  await core.install.confirm({ticket:plan.ticket,confirmed:true});
  await expect(library.remove({binding,token,confirmed:true})).rejects.toThrow(/影响/);
  const next = await library.impact(item);
  expect(next.installations.join()).toContain("开发工具");
  await library.remove({binding,token:next.token,confirmed:true});
  expect(await core.install.list({binding,projectId})).toMatchObject([{source:"removed"}]);
});
it("HIST-01 预览后依赖发生变化不能直接还原，重新核对可恢复", async () => {
  const { scope,store,library } = await setup();
  const dep = await store(draft("skill"));
  const old = { ...draft("agent"),agent:{ role:"校对", instructions:"核实", example:"", permissions:[],dependencies:[dep.ref] } };
  const agent = await store(old);
  const newer = await library.update({ ...agent,draft:{ ...old,agent:{ ...old.agent,dependencies:[] } } });
  const [entry] = await library.history(agent);
  const preview = { ...agent,version:newer.version,entry:entry.id };
  const prior = await library.compare(preview);
  await library.visibility({ ...dep,private:false });
  await expect(library.restore({ ...scope,token:prior.token,confirmed:true })).rejects.toThrow(/依赖/);
  const next = await library.compare(preview);
  expect(await library.restore({ ...scope,token:next.token,confirmed:true })).toMatchObject({ dependencies:[dep.ref] });
});

it("UP-01 旧文库保留占位文件，跳过未完成的写入，缺失首页阻断", async () => {
  const { root } = await setup();
  await writeFiles(root,{"docs/目录/.gitkeep":"","docs/.note.abc.sololog-tmp":"不要上传"});
  const files = new WorkspaceFiles(root,()=>{});
  const entries = await verifyInventory(files);
  expect(entries).toContain("docs/目录/.gitkeep");
  expect(entries).not.toContain("docs/.note.abc.sololog-tmp");
  await fs.unlink(path.join(root,"_index.md"));
  await expect(verifyInventory(files)).rejects.toThrow(/首页|_index/);
});

it("HIST-01 文章改名带走会话历史，不向原位置的新文章返回旧内容", async () => {
  const { core,scope,library } = await setup();
  const path = "文章/步骤.md";
  const original = await core.vault.readDoc(path);
  await core.vault.saveDoc(path,"改过的正文",original.version);
  const renamed = await core.vault.renameDoc(path,"新步骤");
  const ref: ResourceRef = { type:"article",id:"path:" + renamed.path };
  const [entry] = await library.history({ ...scope,ref });
  expect(entry?.source).toBe("session");
  await core.vault.createDoc("文章", "步骤");
  expect(await library.history({ ...scope,ref:{ type:"article",id:"path:" + path } })).toEqual([]);
  const item = await library.detail({ ...scope,ref });
  const plan = await library.compare({ ...scope,ref,version:item.version,entry:entry.id });
  await library.restore({ ...scope,token:plan.token,confirmed:true });
  expect((await core.vault.readDoc(renamed.path)).body).toContain("第一步");
  await core.vault.trashDoc(renamed.path);
  await core.vault.createDoc("文章", "新步骤");
  expect(await library.history({ ...scope,ref })).toEqual([]);
});
const github = vi.fn(async (slug: string) => ({
  id: 77, full_name: slug, description: "Vue 图表", private: false, stargazers_count: 214, forks_count: 9,
  language: "TypeScript", license: { spdx_id: "MIT" }, pushed_at: "2026-03-04T10:00:00Z",
}));
async function setup(projectModel?:()=>Promise<string>) {
  const root = await makeVault({
    "docs/文章/收藏.md": "# 图表\n\n[项目](https://github.com/example/demo)\n\n[做法](步骤.md)",
    "docs/文章/步骤.md": "第一步",
  });
  const bin = await tempDir("history-trash");
  const core = await createCore({ vaultPath: root, mode: "test", dataDir: await tempDir(), github, projectModel, logger: silentLogger,
    installProbe:async()=>({version:"test",skill:true,readOnlyAgent:false}),
    ai: deps => ({
      ...unavailableAi(deps),
      async status() {
        const tool = deps.settings().ai.tool;
        return {tool,tools:[{tool,path:"fake",outsidePath:false,models:[],version:null}]};
      },
    }),
    platform: { trash: file => fs.rename(file,path.join(bin,path.basename(file))) } });
  opened.push(core);
  const { workspace, library } = core;
  const { binding } = await workspace.list();
  await workspace.enable({ binding, confirmed: true });
  const scope = { binding };
  async function store(draft: DraftInput, attachment?: { path: string; purpose: string; base64: string }) {
    const { id, version } = await workspace.save({ binding, draft, attachment });
    const result = await workspace.archive({ binding, id, version });
    expect(result.id).toBe(id);
    expect(result.type).toBe(draft.type);
    const ref = { type: draft.type, id };
    const detail = await library.detail({ binding, ref });
    return { binding, ref, version: detail.version };
  }
  return { root, core, scope, binding, workspace, library, store };
}

function draft(type: DraftInput["type"], title = "图示"): DraftInput {
  return { type, id: randomUUID(), title, folder: "开发/前端", private: true, body: "",
    skill: { scenario: "排障", inputs: "", result: "", steps: ["复现"], example: "" } };
}
const tool = { kind: "url" as const, purpose: "在线图示", platform: "", version: "", url: "https://example.org/", usage: "", output: "" };
const executable = { ...tool, kind: "file" as const, purpose:"离线图示", platform: "Windows", version: "2", usage: "选择文件", output: "图表", url: "" };
const binary = { path: "diagram.exe", purpose: "程序", base64: "AABhYmM=" };

it("RES-01 RES-07 只改备注或用途不读文章及另一库，过期回执不能覆盖新版本", async () => {
  const { store, library, scope } = await setup();
  const selected = await store({ ...draft("tool"), tool });
  const card = await library.bookmark({ ...scope, url:"https://example.org/read", title:"读物", folder:"阅读" });
  const target = { ...scope, ref:{ type:card.type, id:card.id }, version:card.version };
  const data = await library.detail(selected);
  const reads = vi.spyOn(fs,"readFile");
  const keys = vi.spyOn(WorkspaceFiles.prototype,"bytes");
  try {
    const saved = await library.update({ ...target,note:"只改备注" });
    expect(saved.bookmark?.note).toBe("只改备注");
    expect(keys.mock.calls.some(([key]) => key.includes(selected.ref.id))).toBe(false);
    await expect(library.update({ ...target,note:"旧页" })).rejects.toMatchObject({ code:"conflict" });
    expect((await library.detail(target)).version).toBe(saved.version);
    keys.mockClear();
    const next = await library.update({ ...selected,draft:{ ...data.draft!,tool:{ ...tool,purpose:"新用途" } } });
    expect(next.tool?.purpose).toBe("新用途");
    expect(keys.mock.calls.some(([key]) => key.includes(card.id))).toBe(false);
    expect(reads.mock.calls.some(([file]) => String(file).endsWith(".md"))).toBe(false);
  } finally {
    keys.mockRestore();
    reads.mockRestore();
  }
});

it("RES-01 RES-07 卡片详情只读取所选原件，不重扫文章或打开其他卡片", async () => {
  const { root, store, library, scope } = await setup();
  const selected = await store({ ...draft("tool"), tool });
  const card = await library.bookmark({ ...scope, url:"https://example.org/read", title:"读物", folder:"阅读" });
  const target = { ...scope, ref:{ type:card.type, id:card.id } };
  await writeFiles(root,{
    [".solobase/articles/"+randomUUID()+".json"]:"{}",
    ".solobase/categories/bookmarks/阅读/_index.json":'{"private":true}',
  });
  const reads = vi.spyOn(WorkspaceFiles.prototype,"bytes");
  try {
    expect(await library.detail(target)).toMatchObject({ id:card.id, inherited:true, bookmark:card.bookmark });
    expect(reads.mock.calls.some(([key]) => key.includes(selected.ref.id) || key.endsWith("tool.yaml"))).toBe(false);
    reads.mockClear();
    expect(await library.detail(selected)).toMatchObject({ id:selected.ref.id, version:selected.version, tool });
    expect(reads.mock.calls.some(([key]) => key.includes(card.id) || key.startsWith("bookmarks/"))).toBe(false);
    await expect(library.list(scope)).rejects.toThrow(/核对/);
  } finally { reads.mockRestore(); }
});

it("RES-01 RES-07 卡片详情兼容旧路径，拒绝重复、失效、损坏和过期绑定", async () => {
  const { root, store, library, scope, workspace } = await setup();
  const selected = await store({ ...draft("tool"), tool });
  const card = await library.bookmark({ ...scope, url:"https://example.org/read", title:"读物", folder:"阅读" });
  const target = { ...scope, ref:{ type:card.type, id:card.id } };
  for (const item of [selected,target]) {
    await expect(library.detail({ ...item, binding:randomUUID() })).rejects.toMatchObject({ code:"cancelled" });
    for (const id of [randomUUID(),"../假标识"]) {
      await expect(library.detail({ ...scope, ref:{ ...item.ref,id } })).rejects.toMatchObject({ code:"conflict" });
    }
  }
  const old = path.join(root,"bookmarks",card.id+".json");
  await fs.copyFile(path.join(root,"bookmarks/阅读/读物.json"),old);
  await expect(library.detail(target)).rejects.toThrow(/两份/);
  await fs.unlink(path.join(root,locationKey("bookmarks",card.id)));
  expect((await library.detail(target)).version).toBe(card.version);
  await fs.unlink(old);
  await expect(library.detail(target)).rejects.toMatchObject({ code:"conflict" });
  const dir = path.join(root,"tools",selected.ref.id);
  await fs.rename(path.join(root,"tools/开发/前端/图示"),dir);
  await fs.unlink(path.join(root,locationKey("tools",selected.ref.id)));
  expect((await library.detail(selected)).version).toBe(selected.version);
  const yaml = path.join(dir,"tool.yaml");
  const original = await fs.readFile(yaml);
  await fs.writeFile(yaml,"坏数据");
  await expect(library.detail(selected)).rejects.toMatchObject({ code:"conflict" });
  await fs.writeFile(yaml,original);
  await fs.unlink(path.join(root,".solobase/format.json"));
  const { binding } = await workspace.list();
  await expect(library.detail({ ...selected,binding })).rejects.toMatchObject({ code:"conflict" });
});

it("RES-07 RES-01 WS-06 GitHub 摘要和加入共用公开快照，刷新与工具核对另查接口",async () => {
  const url = "https://github.com/Yuliang-Liu/MonkeyOCR";
  const result = { title:"MonkeyOCR", description:"用于解析文档。" };
  const run = vi.fn(async () => JSON.stringify(result));
  const { library, scope, store } = await setup(run);
  const web = vi.spyOn(pages,"readWeb").mockRejectedValue(new Error("不应抓网页"));
  const request = vi.spyOn(globalThis,"fetch").mockRejectedValue(new Error("不应绕过注入接口"));
  try {
    github.mockClear();
    const summary = await library.summarize({...scope,type:"bookmark",url});
    expect(summary).toEqual(result);
    const card = await library.bookmark({...scope,url,...summary,note:"个人笔记"});
    expect(card.bookmark).toMatchObject({description:result.description,stars:214,note:"个人笔记"});
    expect(github).toHaveBeenCalledExactlyOnceWith("Yuliang-Liu/MonkeyOCR");
    await library.refresh({...scope,ref:{id:card.id,type:"bookmark"},version:card.version});
    expect(github).toHaveBeenCalledTimes(2);
    await library.summarize({...scope,type:"tool",url});
    const saved = await store({...draft("tool"),tool:{...tool,url}});
    await library.check(saved);
    expect(github).toHaveBeenCalledTimes(4);
    expect(run).toHaveBeenCalledTimes(2);
    expect(web).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  } finally {
    web.mockRestore();
    request.mockRestore();
  }
});

it("RES-07 WS-06 新增仓库的展示文字与身份独立，刷新只改快照", async () => {
  const { library, scope } = await setup();
  const url = "https://github.com/example/demo";
  const card = await library.bookmark({ ...scope,url,title:"图表示例",description:"添加时的摘要",note:"私密想法" });
  expect(card).toMatchObject({ title:"图表示例",description:"添加时的摘要",added:expect.any(Number) });
  const ref = {type:card.type,id:card.id};
  const changed = await library.update({ ...scope,ref,version:card.version,title:"图表",description:"我写的说明" });
  const old = await github("example/demo");
  github.mockResolvedValueOnce({...old,description:"Remote text",stargazers_count:1245});
  const refreshed = await library.refresh({ ...scope,ref,version:changed.version });
  expect(refreshed).toMatchObject({ title:"图表",description:"我写的说明",added:card.added,
    bookmark:{ url,name:"example/demo",stars:1245,note:"私密想法",description:"我写的说明" } });
  await expect(library.update({ ...scope,ref,version:refreshed.version,url:"https://other.com" })).rejects.toThrow(/仓库/);
  github.mockClear();
  expect(await library.bookmark({ ...scope,url:url+".git",title:"重复" })).toMatchObject({ duplicate:true,id:card.id,title:"图表" });
  expect(github).not.toHaveBeenCalled();
});

it("WS-06 RES-07 刷新收藏不读取文章索引，取快照期间发生编辑则保留新内容", async () => {
  const { root,library,scope } = await setup();
  const card = await library.bookmark({ ...scope,url:"https://github.com/example/demo" });
  const current = { ...scope,ref:{ type:card.type,id:card.id },version:card.version };
  const remote = await github("example/demo");
  github.mockImplementationOnce(async () => {
    await library.update({ ...current,description:"边刷新边修改" });
    return { ...remote,stargazers_count:500 };
  });
  await expect(library.refresh(current)).rejects.toThrow(/变化/);
  const saved = await library.detail(current);
  expect(saved).toMatchObject({description:"边刷新边修改",bookmark:{stars:214}});
  await writeFiles(root,{ [".solobase/articles/"+randomUUID()+".json"]:"{}" });
  github.mockResolvedValueOnce({ ...remote,stargazers_count:900 });
  expect(await library.refresh({ ...current,version:saved.version })).toMatchObject({
    description:"边刷新边修改",bookmark:{stars:900},
  });
});

it("RES-07 普通网页按规范地址去重，支持编辑、移动与冲突保护", async () => {
  const { library, scope } = await setup();
  const url = "https://Reading.EXAMPLE.org:443";
  const book = await library.bookmark({ ...scope,url,title:"图书",description:"参考书",folder:"图书" });
  expect(book).toMatchObject({ private:true,folder:"图书",title:"图书",description:"参考书",
    bookmark:{ url:"https://reading.example.org/",repoId:null,kind:"link",name:"reading.example.org",stars:0,forks:0 } });
  expect(searchResources(await library.list(scope),"reading.example.org").map(row=>row.id)).toEqual([book.id]);
  expect(await library.bookmark({ ...scope,url:"https://reading.example.org/" })).toMatchObject({ duplicate:true,id:book.id });
  const other = await library.bookmark({ ...scope,url:"https://reading.example.org/book",title:"图书",folder:"其他" });
  const current = { ...scope,ref:{ type:book.type,id:book.id },version:book.version };
  await expect(library.refresh(current)).rejects.toThrow(/请选择 GitHub 仓库/);
  await expect(library.update({ ...current,folder:"其他" })).rejects.toThrow(/同名/);
  await expect(library.update({ ...current,url:other.bookmark!.url })).rejects.toThrow(/已.*收藏|重复/);
  await expect(library.update({ ...current,url:"https://github.com/example/demo" })).rejects.toThrow(/仓库/);
  for (const bad of ["ftp://example.com","https://example:test@example.com","javascript:alert(1)","not url"]) {
    await expect(library.bookmark({ ...scope,url:bad })).rejects.toThrow(/网址/);
    await expect(library.update({ ...current,url:bad })).rejects.toThrow(/网址/);
  }
  const saved = await library.update({ ...current,url:"https://docs.example.org/book",title:"新图书",folder:"其他",note:"备注" });
  expect(saved).toMatchObject({ id:book.id,title:"新图书",description:"参考书",folder:"其他",private:true,
    bookmark:{ name:"docs.example.org",url:"https://docs.example.org/book",note:"备注" } });
  await expect(library.update({ ...current,title:"旧版本" })).rejects.toThrow();
  const moved = await library.update({ ...current,version:saved.version,folder:"",note:"" });
  expect(moved).toMatchObject({folder:"",bookmark:{note:""}});
  await expect(library.update({ ...current,version:moved.version,title:"" })).rejects.toThrow();
});

it("RES-01 RES-09 文件工具保留平台和原件，详情备注与用途分开，拖动保留身份", async () => {
  const { library,store,scope,root } = await setup();
  const file = { ...executable,version:"",usage:"",output:"" };
  const current = await store({ ...draft("tool"),tool:file },binary);
  const rows = await library.list(scope);
  const first = rows.find(row=>row.id===current.ref.id)!;
  expect(first).toMatchObject({ tool:file,fileSize:5,added:expect.any(Number),description:file.purpose });
  const saved = await library.update({ ...current,note:"私人用法" });
  const moved = await library.update({ ...current,version:saved.version,folder:"工具箱" });
  expect(moved).toMatchObject({ id:first.id,note:"私人用法",added:first.added,folder:"工具箱",draft:{ tool:file } });
  expect(await fs.readFile(path.join(root,"tools","工具箱","图示","tool.yaml"),"utf8")).not.toContain("私人用法");
  expect((await library.list(scope)).find(row=>row.id===first.id)).not.toHaveProperty("note");
});

it("RES-01 修改网址只拦截同库重复地址，保留原值和历史同源资料", async () => {
  const { library,store } = await setup();
  await store({ ...draft("tool"),tool });
  const same = await store({ ...draft("tool","同源工具"),tool });
  expect((await library.update({ ...same,folder:"历史" })).folder).toBe("历史");
  const form = { ...draft("tool","另一个工具"),tool:{...tool,url:"https://demo.test"} };
  const current = await store(form);
  const changeUrl = (url:string) => library.update({ ...current,draft:{ ...form,tool:{...tool,url} } });
  await expect(changeUrl("https://EXAMPLE.ORG:443")).rejects.toThrow(/网址.*存在/);
  await expect(changeUrl("javascript:alert(1)")).rejects.toThrow(/网址/);
  expect((await library.detail(current)).draft?.tool?.url).toBe(form.tool.url);
  expect((await changeUrl("https://example.org/other")).draft?.tool?.url).toBe("https://example.org/other");
});

it("RES-09 四种资料同库移动保留身份、附件，并拒绝覆盖同名条目", async () => {
  const { store,library } = await setup();
  const inputs: DraftInput[] = [
    { ...draft("tool"),tool }, draft("skill"),
    { ...draft("agent"),agent:{role:"校对",instructions:"逐句核对",permissions:[],dependencies:[],example:""} },
    { ...draft("workflow"),workflow:{goal:"交接",input:"任务",steps:[{ executor:null,action:"核对",output:"结果" }]} },
  ];
  for (const input of inputs) {
    const current = await store(input);
    await store({ ...input,id:randomUUID(),folder:"目标" });
    const before = await library.detail(current);
    await expect(library.update({ ...current,folder:"目标" })).rejects.toThrow(/同名/);
    const moved = await library.update({ ...current,folder:"移动/目标" });
    expect(moved).toMatchObject({id:before.id,folder:"移动/目标",files:before.files});
    const undone = await library.update({ ...current,version:moved.version,folder:before.folder });
    expect(undone).toMatchObject({id:before.id,folder:before.folder,files:before.files});
  }
});

it("WS-07 空目录跨次读取，目录只归对应类型，祖先私有约束仍生效", async () => {
  const { root, library, scope, store } = await setup();
  expect(await library.folders(scope)).toEqual([]);
  await library.createFolder({ ...scope, type:"bookmark", parent:"", name:"图表" });
  await library.createFolder({ ...scope, type:"bookmark", parent:"图表", name:"白板" });
  await library.createFolder({ ...scope, type:"tool", parent:"", name:"图表" });
  await writeFiles(root, { ".solobase/categories/bookmarks/图表/_index.json": '{"private":true}' });
  const saved = await library.bookmark({ ...scope, folder:"图表/白板", private:false, url:"https://github.com/example/demo" });
  expect(saved).toMatchObject({ folder:"图表/白板", inherited:true, private:false });
  expect(await library.folders(scope)).toEqual(expect.arrayContaining([
    { type:"bookmark", folder:"图表", private:true }, { type:"bookmark", folder:"图表/白板", private:true },
    { type:"tool", folder:"图表", private:false },
  ]));
  expect(await verifyInventory(new WorkspaceFiles(root,()=>{}))).toContain(".solobase/categories/tools/图表/_index.json");
  await store(draft("skill"));
  await library.createFolder({ ...scope, type:"skill", parent:"开发/前端", name:"组件" });
  expect(await library.folders(scope)).toContainEqual({ type:"skill", folder:"开发/前端/组件", private:false });
});

it("WS-07 拒绝无效父级、路径穿越、覆盖已有或隐式目录", async () => {
  const { library, scope, store } = await setup();
  const make = (parent:string,name:string) => library.createFolder({ ...scope, type:"skill", parent,name });
  await store(draft("skill"));
  await make("","Docs");
  await expect(make("","docs")).rejects.toThrow(/同名/);
  await expect(make("","开发")).rejects.toThrow(/同名/);
  await expect(make("开发","前端")).rejects.toThrow(/同名/);
  await expect(make("无效","新目录")).rejects.toThrow(/父目录/);
  const long = "长/".repeat(1023) + "长";
  await expect(make(long,"名")).rejects.toThrow(/路径过长/);
  await expect(make(long,"")).rejects.toThrow(/目录名称/);
  await expect(make(long.slice(2),"名名")).rejects.toThrow(/父目录/);
  for (const value of ["", " ", "..","a/b","a\\b","_index.json",".git","C:"]) {
    await expect(make("",value)).rejects.toThrow();
  }
  expect(await library.folders(scope)).toEqual([{type:"skill", folder:"Docs", private:false}]);
});

it("WS-07 同名前缀不等于上级目录，隐式上级允许新建，损坏资源不影响其他库", async () => {
  const { root, library, scope, store } = await setup();
  await store(draft("skill"));
  await writeFiles(root, {
    [".solobase/tools/" + randomUUID() + ".json"]: "{}",
    ".solobase/categories/skills/历史/其他.txt": "保留旧文件",
  });
  const create = (parent:string,name:string) => library.createFolder({ ...scope,type:"skill",parent,name });
  await expect(create("开","记录")).rejects.toThrow(/父目录/);
  await create("开发","记录");
  await create("","开");
  expect(await library.folders(scope)).toHaveLength(2);
});

it("IN-01 RES-01 RES-04 RES-05 只写一个字段也能暂存，默认空表单不造待办", async () => {
  const { scope, workspace } = await setup();
  const agent = { role:"写职责",instructions:"",example:"",permissions:[],dependencies:[] };
  const workflow = { goal:"", input:"", steps:[{ action:"尚未完成", executor:null,output:"" }] };
  for (const item of [{ ...draft("tool",""),tool },{ ...draft("agent",""),agent },{ ...draft("workflow",""),workflow }]) {
    expect((await workspace.save({ ...scope,draft:item })).type).toBe(item.type);
  }
  const blank = { ...draft("agent",""),agent:{ ...agent,role:"" } };
  await expect(workspace.save({ ...scope,draft:blank })).rejects.toThrow(/空白/);
  expect((await workspace.list()).drafts).toHaveLength(3);
});

it("RES-01 FIND-01 两类工具独立校验，原件进入主仓，目录与说明可查，二进制不返回文本", async () => {
  const { scope, store, library, root } = await setup();
  const url = await store({ ...draft("tool"), tool });
  const local = await store({ ...draft("tool", "离线"), tool: executable }, binary);
  expect((await library.detail(url)).draft?.tool).toEqual(tool);
  const detail = await library.detail(local);
  expect(detail.files.find(f => f.path === binary.path)).toMatchObject({ size: 5 });
  expect((await library.file({ ...local, path: binary.path })).text).toBeUndefined();
  const items = await library.list(scope);
  expect(searchResources(items, "在线图示").map(x => x.id)).toEqual([url.ref.id]);
  expect(searchResources(items, ".exe")).toEqual([]);
  expect(searchResources(items, ".exe", "tool").map(x => x.id)).toEqual([local.ref.id]);
  const key = "tools/开发/前端/离线/" + binary.path;
  const files = new WorkspaceFiles(root, () => {});
  expect(await verifyInventory(files)).toEqual(expect.arrayContaining(["_index.md", "docs/文章/收藏.md", key]));
  await fs.writeFile(path.join(root, key), Buffer.from([1,2,3,4,5]));
  await expect(verifyInventory(files)).rejects.toThrow();
  expect((await resources(files)).find(row=>row.id === local.ref.id)?.version).toBe("");
  await expect(resources(files,true,"catalog")).rejects.toThrow(/校验失败/);
  const damaged = await library.detail(local);
  expect(damaged).toMatchObject({title:"离线",draft:{tool:executable}});
  expect(damaged.version).not.toBe(local.version);
  expect(damaged.missing.join()).toContain(binary.path);
  await expect(library.file({...local,version:damaged.version,path:binary.path})).rejects.toThrow();
  await expect(library.update({...local,version:damaged.version,folder:"新目录"})).rejects.toThrow(/原件：diagram.exe/);
  const fixed = await library.update({...local,version:damaged.version,attachments:[binary]});
  expect(fixed.missing).toEqual([]);
  expect((await fs.readFile(path.join(root,key))).toString("base64")).toBe(binary.base64);
  await fs.unlink(path.join(root,key));
  const missing = await library.detail(local);
  const replacement = {...binary,path:"diagram2.exe"};
  const repaired = await library.update({...local,version:missing.version,removeFiles:[binary.path],attachments:[replacement]});
  expect(repaired.fileNames).toContain(replacement.path);
  expect(repaired.missing).toEqual([]);
  await expect(library.update({...local,version:repaired.version,removeFiles:[binary.path]})).rejects.toThrow(/未找到/);
  const moved = await library.update({...local,version:repaired.version,folder:"已修复"});
  expect(moved.fileNames).toContain(replacement.path);
});

it("RUN-01 HIST-01 工具缺件仍可读说明并按版本还原，原件再次变化拒绝覆盖", async () => {
  const { root,store,scope,library } = await setup();
  const item = await store({...draft("tool"),tool:executable},binary);
  const edited = await library.update({...item,folder:"其他"});
  const key = path.join(root,"tools","其他","图示",binary.path);
  await fs.unlink(key);
  const missing = await library.detail(item);
  expect(missing.missing.join()).toContain(binary.path);
  expect(missing.version).not.toBe(edited.version);
  const [entry] = await library.history(item);
  const preview = () => library.compare({...item,version:missing.version,entry:entry.id});
  const old = await preview();
  await fs.writeFile(key,"稍后更新");
  await expect(library.restore({...scope,token:old.token,confirmed:true})).rejects.toThrow();
  expect(await fs.readFile(key,"utf8")).toBe("稍后更新");
  await fs.unlink(key);
  const plan = await preview();
  const restored = await library.restore({...scope,token:plan.token,confirmed:true});
  expect(restored.missing).toEqual([]);
  expect(restored.folder).toBe("其他");
  expect((await fs.readFile(key)).toString("base64")).toBe(binary.base64);
});

it("HIST-01 还原计划只保存版本引用，确认时重新读取所选历史", async () => {
  const { store,scope,library } = await setup();
  const item = await store({...draft("tool"),tool:executable},binary);
  const changed = await library.update({...item,folder:"其他"});
  const [entry] = await library.history(item);
  const { History } = await import("../../src/library/history/service.ts");
  const selected = vi.spyOn(History.prototype,"selected");
  try {
    const closed = await library.compare({...item,version:changed.version,entry:entry.id});
    await library.release({...scope, token:closed.token});
    await library.release({...scope, token:closed.token});
    await expect(library.restore({...scope,token:closed.token,confirmed:true})).rejects.toThrow(/核对/);
    const plan = await library.compare({...item,version:changed.version,entry:entry.id});
    selected.mockRejectedValueOnce(new Error("历史已不可用"));
    await expect(library.restore({...scope,token:plan.token,confirmed:true})).rejects.toThrow("历史已不可用");
  } finally { selected.mockRestore(); }
});

it("RES-09 删除前核对上版，缺少基线时不推断上线状态", async () => {
  const { store,library } = await setup();
  const item = await store({...draft("tool"),tool,private:false});
  expect((await library.impact(item)).public).toBeNull();
});

it("RES-01 RES-04 LINK-01 目录、关联和无关角色均不读取工具二进制，选中工具才校验", async () => {
  const { store,scope,library } = await setup();
  const file = await store({...draft("tool"),tool:executable},binary);
  await store({...draft("tool","配套工具"),tool:executable},{...binary,base64:Buffer.alloc(128 * 1024,19).toString("base64")});
  const actor = await store({...draft("agent"),agent:{role:"回复",instructions:"核对",example:"",permissions:[],dependencies:[]}});
  const describe = vi.spyOn(WorkspaceFiles.prototype,"describe");
  try {
    await library.list(scope);
    await library.detail(actor);
    await library.update({ ...actor,folder:"归档" });
    expect(await library.links(file)).toEqual([]);
    expect(describe).not.toHaveBeenCalled();
    await library.detail(file);
    expect(describe).toHaveBeenCalledTimes(1);
  } finally { describe.mockRestore(); }
});

it("RES-01 RES-04 RES-05 不合格可暂存，归档拒绝凭据地址、缺件、空指令与循环", async () => {
  const { store, workspace } = await setup();
  await expect(store({ ...draft("tool"), tool: { ...tool, url: "https://me:secret@example.org" } })).rejects.toThrow(/网址|凭据/);
  await expect(store({ ...draft("tool"), tool: executable })).rejects.toThrow(/原件|文件/);
  await expect(store({ ...draft("agent"), agent: { role: "评审", instructions: " ", permissions: [], dependencies: [], example: "" } })).rejects.toThrow(/指令/);
  const workflow = draft("workflow");
  const step = { action: "验证", executor: { type: "workflow" as const, id: workflow.id }, output: "结论" };
  await expect(store({ ...workflow, workflow: { goal: "构建", input: "代码", steps: [step] } })).rejects.toThrow(/步骤|执行者|循环/);
  expect((await workspace.list()).drafts).toHaveLength(4);
});

it("RES-04 RES-05 LINK-01 RES-09 引用随身份移动，直接依赖拦删除，移除手工关系不移除依赖", async () => {
  const { scope, root, store, library } = await setup();
  const skill = await store(draft("skill"));
  const role = { ...draft("agent"), agent: { role: "校对", instructions: "核对", permissions: [], example: "", dependencies: [skill.ref] } };
  const agent = await store(role);
  const flow = { ...draft("workflow"), workflow: { goal: "复核", input: "文档", steps: [
    { executor: agent.ref, action: "检查", output: "结论" }, { executor: null, action: "签字", output: "签名" },
  ] } };
  const workflow = await store(flow);
  expect(await fs.readFile(path.join(root,"agents", agent.ref.id, "instructions.md"), "utf8")).toContain("核对");
  expect(await fs.readFile(path.join(root,"workflows", workflow.ref.id, "workflow.yaml"), "utf8")).toContain("结论");
  await library.link({ ...scope, ref: agent.ref, target: skill.ref, reason: "复核原因" });
  const links = await library.links(skill);
  expect(links.map(item => item.kind).sort()).toEqual(["dependency", "manual"]);
  const edge = links.find(item => item.kind === "manual");
  await library.unlink({ ...scope, ref: agent.ref, id: edge?.id ?? "" });
  expect((await library.links(skill)).map(item => item.kind)).toEqual(["dependency"]);
  const impact = await library.impact(agent);
  expect(impact.blocked).toBe(true);
  await expect(library.remove({ ...scope, token: impact.token, confirmed: true })).rejects.toThrow();
  await library.update({ ...agent, draft: { ...role, title: "校稿", folder: "其他" } });
  expect((await library.links(workflow))[0].title).toBe("校稿");
  const gone = await library.impact(workflow);
  await library.remove({ ...scope, token: gone.token, confirmed: true });
  await expect(library.detail(workflow)).rejects.toThrow();
  await expect(library.remove({ ...scope, token: gone.token, confirmed: true })).rejects.toThrow();
});

it("RES-07 旧页只预览，公开快照去重，失配和失败不覆盖原件", async () => {
  const { root, scope, library } = await setup();
  const source = path.join(root, "docs/文章/收藏.md");
  const before = await fs.readFile(source);
  const [row] = await library.imports(scope);
  expect(row.url).toBe("https://github.com/example/demo");
  expect((await library.list(scope)).filter(i => i.type === "bookmark")).toEqual([]);
  const first = await library.bookmark({ ...scope, url: row.url, note: "我的" });
  expect(first).toMatchObject({ private: true, duplicate: false, bookmark: { repoId: 77, stars: 214 } });
  expect(first.folder).toBeTruthy();
  const duplicate = await library.bookmark({ ...scope, url: row.url + ".git", folder: "不覆盖" });
  expect(duplicate).toMatchObject({ duplicate: true, id: first.id, folder: first.folder, bookmark: { note: "我的" } });
  const ref: ResourceRef = { type: "bookmark", id: first.id };
  const current = { ...scope, ref, version: first.version };
  const old = await github("example/demo");
  github.mockResolvedValueOnce({ ...old, id: 88 });
  await expect(library.refresh(current)).rejects.toThrow(/身份/);
  github.mockRejectedValueOnce(new Error("断网"));
  await expect(library.refresh(current)).rejects.toThrow();
  expect((await library.detail(current)).version).toBe(first.version);
  expect(await fs.readFile(source)).toEqual(before);
  await expect(library.bookmark({ ...scope, url: row.url + "/issues" })).rejects.toThrow();
});

it("LINK-01 关联查询每篇文章只读一次正文，保留双向链接且下一次可见修改", async () => {
  const { library, scope, root } = await setup();
  const ref:ResourceRef = { type:"article", id:"path:文章/收藏.md" };
  const read = vi.spyOn(fs,"readFile");
  try {
    const links = await library.links({ ...scope, ref });
    expect(links).toMatchObject([{ kind:"body", incoming:false, path:"文章/步骤.md" }]);
    const names = read.mock.calls.map(([name]) => String(name)).filter(name => name.endsWith(".md"));
    expect(names.filter(name => name.endsWith("收藏.md"))).toHaveLength(1);
    expect(names.filter(name => name.endsWith("步骤.md"))).toHaveLength(1);
    await fs.writeFile(path.join(root,"docs/文章/收藏.md"),"没有链接");
    expect(await library.links({ ...scope, ref })).toEqual([]);
  } finally {
    read.mockRestore();
  }
});

it("LINK-01 收藏与工具的正文入链匹配规范路径，忽略失效地址", async () => {
  const { library, scope, root, store } = await setup();
  const kit = await store({ ...draft("tool","流程 图"), tool });
  const card = await library.bookmark({ ...scope, folder:"阅读", title:"读物", url:"https://example.org/book" });
  const text = [
    "[书](/bookmarks/阅读/读物/)", "[图](/tools/开发/前端/流程-图/#图例)",
    "[已移除](/tools/开发/前端/旧名称/)", "[不存在](无.md)",
  ].join("\n");
  await fs.writeFile(path.join(root,"docs/文章/收藏.md"),text);
  const article = { type:"article" as const, id:"path:文章/收藏.md" };
  const book = {type:card.type,id:card.id};
  expect(await library.links({ ...scope, ref:article })).toMatchObject([
    {kind:"body",incoming:false,target:book}, {kind:"body",incoming:false,target:kit.ref},
  ]);
  for (const ref of [book,kit.ref]) {
    expect(await library.links({...scope,ref})).toMatchObject([{kind:"body",incoming:true,target:article}]);
  }
});

it("LINK-01 正文与手工边并存，删除目标保留失效提示", async () => {
  const { library, scope, store } = await setup();
  const items = await library.list(scope);
  const article = items.find(item => item.path === "文章/收藏.md");
  if (!article) throw new Error("缺来源");
  const ref = { type: article.type, id: article.id };
  expect((await library.links({ ...scope, ref }))[0].kind).toBe("body");
  const target = await store(draft("skill"));
  await library.link({ ...scope, ref, target: target.ref, reason: "见步骤" });
  const plan = await library.impact(target);
  expect(plan.blocked).toBe(false);
  await library.remove({ ...scope, token: plan.token, confirmed: true });
  expect((await library.links({ ...scope, ref })).find(l => l.kind === "manual")?.missing).toBe(true);
});

it("HIST-01 卡片普通保存不查文库，还原仍须复核跨库身份冲突", async () => {
  const { root,library,scope,store } = await setup();
  const item = await store({...draft("tool"),tool});
  const saved = await library.update({...item,note:"备注"});
  const [entry] = await library.history(item);
  const preview = await library.compare({ ...item,version:saved.version,entry:entry.id });
  await writeFiles(root,{ [".solobase/articles/"+randomUUID()+".json"]:"{}" });
  await expect(library.restore({ ...scope,token:preview.token,confirmed:true })).rejects.toThrow(/核对/);
  expect((await library.detail(item)).version).toBe(saved.version);
});

it("HIST-01 二进制整包还原保留位置与私有开关，旧预览不可重放", async () => {
  const { library, scope, store, root } = await setup();
  const original = { ...draft("tool"), tool: executable };
  const target = await store(original, binary);
  const updated = await library.update({ ...target, draft: { ...original, title: "更新", folder: "新位置", private: false },
    attachments: [{ ...binary, base64: "YWJj" }], confirmPublic: true });
  const entry = (await library.history(target)).find(i => i.source === "session");
  if (!entry) throw new Error("缺会话历史");
  const preview = await library.compare({ ...target, version: updated.version, entry: entry.id });
  const file = preview.files.find(item => item.path === binary.path);
  expect(file?.after?.text).toBeUndefined();
  expect(file?.before?.text).toBeUndefined();
  expect(file?.after?.size).toBe(5);
  const restored = await library.restore({ ...scope, token: preview.token, confirmed: true });
  expect(restored).toMatchObject({ title: original.title, folder: "新位置", private: false });
  expect(await fs.readFile(path.join(root, "tools", "新位置", original.title, binary.path))).toEqual(Buffer.from(binary.base64, "base64"));
  await expect(library.restore({ ...scope, token: preview.token, confirmed: true })).rejects.toThrow();
});

it("RES-09 目标私有祖先变化需另行确认，旧版本不能覆盖", async () => {
  const { root, library, store } = await setup();
  await writeFiles(root, { ".solobase/categories/tools/受限/_index.json": '{"private":true}' });
  const initial = { ...draft("tool"), tool, folder: "受限", private: false };
  const target = await store(initial);
  const moved = { ...initial, folder: "公开" };
  await expect(library.update({ ...target, draft: moved })).rejects.toMatchObject({ details: { field: "confirmPublic" } });
  const fresh = await library.update({ ...target, draft: moved, confirmPublic: true });
  expect(fresh.inherited).toBe(false);
  await expect(library.update({ ...target, draft: initial })).rejects.toMatchObject({ code: "conflict" });
});
it("HIST-01 同一份 Skill 从 Git 整包找回，转私有和身份保持，提交缺件不混用工作区", async () => {
  const { root, store, library, scope } = await setup();
  const input = draft("skill");
  const script = { path:"scripts/check.py",purpose:"示例",base64:Buffer.from("print('ok')").toString("base64") };
  const target = await store(input,script);
  git(root,"init","-b","main");
  configureRepo(root);
  git(root,"add","--","docs",".solobase","skills");
  git(root,"commit","-m","整包");
  const file = "skills/" + input.id + "/" + script.path;
  git(root,"rm","--cached","--",file);
  git(root,"commit","-m","漏件");
  const changed = await library.update({ ...target, removeFiles:[script.path], draft:{ ...input,title:"改名",folder:"维护" } });
  const current = { ...target,version:changed.version };
  const entries = await library.history(current);
  const commits = entries.filter(item => item.source === "git");
  expect(commits).toHaveLength(2);
  await expect(library.compare({ ...current,entry:commits[0].id })).rejects.toThrow(/缺少/);
  const preview = await library.compare({ ...current,entry:commits[1].id });
  expect(preview.files.find(f => f.path === script.path)?.after?.text).toContain("print");
  const result = await library.restore({ ...scope,token:preview.token,confirmed:true });
  expect(result).toMatchObject({ id:input.id,folder:"维护",private:true,title:input.title });
  expect((await library.file({ ...target,version:result.version,path:script.path })).text).toContain("print");
  const second = await createCore({ mode:"test",dataDir:await tempDir(),vaultPath:root,logger:silentLogger });
  opened.push(second);
  const { binding } = await second.workspace.list();
  expect((await second.library.detail({ binding,ref:target.ref })).version).toBe(result.version);
},30000);

it("HIST-01 文章只还原正文，保留新头，拒绝迟到的确认", async () => {
  const { scope, core, library } = await setup();
  const path = "文章/步骤.md";
  const original = await core.vault.readDoc(path);
  await core.vault.saveDoc(path,"第二步",original.version);
  await core.vault.setDocProps(path,{ title:"指定标题",private:true },(await core.vault.readDoc(path)).version);
  const ref: ResourceRef = { type:"article",id:"path:" + path };
  const current = { ...scope,ref,version:(await library.detail({ ...scope,ref })).version };
  const session = (await library.history(current))[0];
  const preview = await library.compare({ ...current,entry:session.id });
  expect(preview.files[0].after?.text).toContain("第一步");
  const again = await library.compare({ ...current,entry:session.id });
  await library.restore({ ...scope,token:preview.token,confirmed:true });
  expect(await core.vault.readDoc(path)).toMatchObject({ title:"指定标题",props:{ private:true },body:expect.stringContaining("第一步") });
  await expect(library.restore({ ...scope,token:again.token,confirmed:true })).rejects.toThrow();
});

it("RES-09 UP-01 待办移除附件、凭据、关联与删除标记换机可复核，未知文件阻止上传", async () => {
  const { root, scope, workspace, library,store } = await setup();
  const files = new WorkspaceFiles(root,()=>{});
  const input = { ...draft("tool"),tool:executable };
  const saved = await workspace.save({ ...scope,draft:input,attachment:binary });
  expect(await verifyInventory(files)).toContain("inbox/" + input.id + "/files/" + binary.path);
  const empty = await workspace.save({ ...scope,draft:input,removeFile:binary.path,version:saved.version });
  expect(empty.files).toEqual([]);
  await workspace.discard({ ...scope,id:input.id,version:empty.version });
  const a = await store(draft("skill"));
  const b = await store({ ...draft("tool"),tool });
  await library.link({ ...a,target:{ type:"article",id:"path:文章/收藏.md" },reason:"例子" });
  const effect = await library.impact(b);
  await library.remove({ ...scope,token:effect.token,confirmed:true });
  expect(await verifyInventory(files)).toContain(".solobase/deleted/" + b.ref.id + ".json");
  await writeFiles(root,{"tools/未登记.md":"未知"});
  await expect(verifyInventory(files)).rejects.toThrow(/未登记/);
});

it("RES-07 收藏刷新和备注分别可恢复，拒绝私有项目，限流提示且不泄露输入", async () => {
  const { library,scope,root } = await setup();
  await writeFiles(root,{"docs/文章/普通.md":"- 无网址\n", "docs/文章/旧收藏.md":"## 旧目录\n- 缺链接\n- https://github.com/a/b"});
  const candidates = await library.imports(scope);
  expect(candidates.filter(row => !row.url)).toEqual([{ url: "", label: "缺链接", folder: "旧目录" }]);
  const url = "https://github.com/a/b";
  const first = await library.bookmark({ ...scope,url,note:"旧备注" });
  const ref:ResourceRef = { type:"bookmark", id:first.id };
  const marked = await library.update({ ...scope,ref,version:first.version,note:"新备注",folder:"图示" });
  const live = await library.visibility({ ...scope,ref,version:marked.version,private:false });
  const fresh = await library.refresh({ ...scope,ref,version:live.version });
  expect(fresh.bookmark?.note).toBe("新备注");
  const entry = (await library.history({ ...scope,ref })).at(-1);
  if (!entry) throw new Error("缺少备注版本");
  const diff = await library.compare({ ...scope,ref,entry:entry.id,version:fresh.version });
  expect(await library.restore({ ...scope,token:diff.token,confirmed:true })).toMatchObject({ folder:"图示",private:false,bookmark:{ note:"旧备注" } });
  await expect(snapshot(async () => ({ private:true }),url)).rejects.toThrow(/公开/);
  const minimal = { id:1,private:false,full_name:"a/b",stargazers_count:0,forks_count:0 };
  expect(await snapshot(async () => minimal,url)).toMatchObject({ language:"",license:"",description:"",pushedAt:"" });
  const request = vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(new Response("",{status:429})).mockResolvedValueOnce(new Response("",{status:404}));
  try {
    await expect(snapshot(githubQuery("https://invalid.invalid"),url)).rejects.toThrow(/受限/);
    expect(request.mock.calls[0][0]).toBe("https://api.github.com/repos/a/b");
    await expect(snapshot(githubQuery("http://127.0.0.1:3142"),url)).rejects.toThrow(/不可见/);
  } finally { request.mockRestore(); }
});

it("RES-09 HIST-01 整包变更中断后只回退已核实字节，失锁不能继续修改", async () => {
  const root = await makeVault({"docs/a.md":"old","docs/b.md":"same"});
  const journal = path.join(await tempDir(),"change.json");
  let lost = false;
  const files = new WorkspaceFiles(root,() => { if (lost) throw new Error("失锁"); });
  const write = files.write.bind(files);
  vi.spyOn(files,"write").mockImplementation(async (key,bytes) => { await write(key,bytes); lost = true; });
  const before = new Map([["docs/a.md",Buffer.from("old")],["docs/b.md",Buffer.from("same")]]);
  const after = new Map([["docs/a.md",Buffer.from("new")],["docs/b.md",Buffer.from("changed")]]);
  const source = randomUUID();
  await expect(revise(files,journal,source,before,after)).rejects.toThrow(/失锁/);
  expect(await files.bytes("docs/a.md")).toEqual(Buffer.from("new"));
  const reopened = new WorkspaceFiles(root,()=>{});
  await expect(recover(reopened,journal,randomUUID())).rejects.toThrow();
  await recover(reopened,journal,source);
  expect(await reopened.bytes("docs/a.md")).toEqual(before.get("docs/a.md"));
  expect(await reopened.bytes("docs/b.md")).toEqual(before.get("docs/b.md"));
  expect(await fs.readdir(path.dirname(journal))).toEqual([]);
});

it("CAP-01 abilities 只有明确请求才生成中文名和用途，不传配套文件，不写入或投影到站点",async()=>{
  const answer={title:"中文展示专用名",description:"汇总需要复核的修改。"};
  const run=vi.fn(async()=>JSON.stringify(answer));
  const {root,library,binding}=await setup(run);
  const row=await library.createAbility({binding,type:"skill",title:"review",folder:""});
  const ref={type:"skill" as const,id:row.id};
  const target={binding,ref};
  const added=await library.update({...target,version:row.version,fileChange:{action:"create",path:"private.txt"}});
  const edited=await library.update({...target,version:added.version,fileChange:{action:"write",path:"private.txt",text:"配套文件保密标记"}});
  const args={...target,version:edited.version};
  expect(run).not.toHaveBeenCalled();
  expect(await library.summarizeAbility(args)).toEqual(answer);
  const sent=JSON.stringify(run.mock.calls);
  expect(sent).toContain("执行步骤");
  expect(sent).not.toMatch(/配套文件保密标记|private.txt/);
  expect((await library.detail(target)).version).toBe(edited.version);
  const saved=await library.update({...args,abilityInfo:answer});
  await expect(library.summarizeAbility(args)).rejects.toMatchObject({code:"conflict"});
  expect(run).toHaveBeenCalledTimes(1);
  await library.visibility({...target,version:saved.version,private:false});
  const output=JSON.stringify(siteInputs((await publishSnapshot(new WorkspaceFiles(root,()=>{}),["skills"])).record.batch));
  expect(output).toContain("review");
  expect(output).not.toContain(answer.title);
  expect(output).not.toContain(answer.description);
});
