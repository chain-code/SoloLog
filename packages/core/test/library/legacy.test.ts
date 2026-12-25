import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { isStandalonePage } from "../../src/contract/index.ts";
import { legacyLinks } from "../../src/contract/legacy.ts";
import { toolSchema } from "../../src/contract/resources.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { silentLogger } from "../../src/logger.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

const key = "docs/开源项目收藏/_index.md";
const body = [
  "- ### 图书 / 学习 {anchor=false}",
  "  - [Go 算法](https://github.com/TheAlgorithms/Go/tree/main)",
  "  - [重复](https://github.com/thealgorithms/go.git)",
  "  - [参考](https://example.com/books)",
  "- ### 工具库 {anchor=false}",
  "  - [在线画图](https://excalidraw.com/)",
  "  - [在线画图](https://www.processon.com)",
  "  - [校验](https://github.com/namazso/OpenHashTab/releases)",
  "  - [重复](https://excalidraw.com)",
  "  - [不应导入](https://user:token@example.com/)",
  "  - [不应导入](javascript:alert(1))",
  "## 其他",
  "- [另一个](https://notes.example.org/?v=42&wework_cfm_code=private)",
].join("\n");

const opened: Core[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map(core => core.close()));
  await cleanupTempDirs();
});

async function setup(content?: string) {
  const root = await makeVault(content ? { [key]:content } : {});
  const github = vi.fn(async (slug: string) => ({
    id: 111, full_name: slug, private: false, description: "新说明", stargazers_count: 10, forks_count: 1,
  }));
  const core = await createCore({ mode:"test", logger:silentLogger, vaultPath:root, dataDir:await tempDir("旧页"), github });
  opened.push(core);
  const { workspace, library } = core;
  const { binding } = await workspace.list();
  expect(await fs.readdir(root)).not.toContain(".solobase");
  await workspace.enable({ binding, confirmed:true });
  return { workspace, library, github, root, binding };
}

it("RES-06 RES-07 独立页只认根层约定地址，普通阅读链接按原组展示", () => {
  expect(isStandalonePage("about/_index.md")).toBe(true);
  expect(isStandalonePage("开源项目收藏/_index.md")).toBe(true);
  expect(isStandalonePage("笔记/about/_index.md")).toBe(false);
  expect(isStandalonePage("开源项目收藏/文章.md")).toBe(false);
  expect(legacyLinks(body)).toContainEqual(expect.objectContaining({ group: "图书 / 学习", label: "参考", url: "https://example.com/books" }));
  expect(legacyLinks("![](https://example.org/pic)\n[](https://example.org/page)").map(row => row.label)).toEqual(["example.org"]);
  expect(legacyLinks("[伪造](https://bad:pw@demo.org)\n[私密](https://bad@demo.org)\n[损坏](http://:abc/)")).toEqual([]);
  expect(legacyLinks("[作者](https://github.com/example)\n[非仓库](https://github.com/a/.git)").map(row => row.repository)).toEqual([undefined, undefined]);
  expect(legacyLinks("[发布](https://github.com/a/b.git/releases)")[0].repository).toBe("a/b");
});

it("RES-01 RES-07 只在已启用库离线导入，按用途分流，保留原文并能校验上传", async () => {
  const { workspace, library, root, github, binding } = await setup(body);
  const rows = await library.list({ binding });
  expect(rows).toHaveLength(6);
  expect(rows.filter(row => row.bookmark?.kind === "link").map(row=>row.title).sort()).toEqual(["参考","另一个"]);
  const tools = rows.filter(row => row.type === "tool");
  expect(tools.map(row => row.title).sort()).toEqual(["Excalidraw","OpenHashTab","ProcessOn"]);
  const tab = tools.find(row => row.title === "OpenHashTab")!;
  const ref = { type:tab.type,id:tab.id };
  const item = await library.detail({binding,ref});
  expect(item.draft?.tool).toMatchObject({
    kind:"url",url:"https://github.com/namazso/OpenHashTab/releases",purpose:"在文件属性中查看和核对文件校验值。",
    usage:"从原项目的发行页选择适用版本。",output:"文件校验结果。",
  });
  expect(item.draft?.tool).not.toHaveProperty("sourceUrl");
  expect(rows.find(row=>row.bookmark?.name==="TheAlgorithms/Go")).toMatchObject({type:"bookmark",folder:"图书与学习",bookmark:{
    url:"https://github.com/TheAlgorithms/Go", description:"Go 算法", repoId:null, fetchedAt:"", stars:0, forks:0,
  }});
  expect(github).not.toHaveBeenCalled();
  const inventory = await verifyInventory(new WorkspaceFiles(root,()=>{}));
  expect(inventory).toContain(".solobase/legacy-links.json");
  expect(await fs.readFile(path.join(root,key),"utf8")).toBe(body);
  await workspace.list();
  expect(await library.list({binding})).toEqual(rows);
});

const drawnix = "https://github.com/plait-board/drawnix";
it.each([
  "[画图](" + drawnix + ")\n[网站](https://drawnix.com/)",
  "[网站](https://drawnix.com/)\n[画图](" + drawnix + ")",
])("RES-01 Drawnix 来源与网站去重，编辑后保留原地址、说明、私有状态 %#", async links => {
  const { workspace, library, binding } = await setup(
    "---\ndraft: true\n---\n## 工具库\n" + links,
  );
  const rows = await library.list({binding});
  expect(rows).toHaveLength(1);
  const [{id,type}] = rows;
  const ref = {id,type};
  const item = await library.detail({binding,ref});
  expect(item).toMatchObject({private:true,title:"Drawnix",draft:{tool:{
    kind:"url",url:"https://drawnix.com/",sourceUrl:drawnix,
    purpose:"在线绘制思维导图、流程图和手绘草图，适合整理想法或梳理业务流程。",
    usage:"选择白板或思维导图，添加主题，再拖动分支调整层级。",output:"可继续编辑的白板与导出的图片。",
  }}});
  const draft = {...item.draft!,title:"我的白板"};
  await library.update({binding,ref,version:item.version,draft});
  await workspace.list();
  expect(await library.detail({binding,ref})).toMatchObject({title:"我的白板",private:true,draft:{tool:item.draft!.tool}});
});

it("RES-01 工具来源可省略，只接受不含凭据的 HTTP(S) 地址", () => {
  const tool = {kind:"url",purpose:"网页",platform:"",version:"",url:"https://example.org",usage:"",output:""};
  expect(toolSchema.parse(tool)).toEqual(tool);
  for (const sourceUrl of ["http://example.org/","https://example.org/"]) {
    expect(toolSchema.parse({...tool,sourceUrl}).sourceUrl).toBe(sourceUrl);
  }
  for (const sourceUrl of ["ftp://example.org","javascript:alert(1)","https://user:pw@example.org","not-url"]) {
    expect(toolSchema.safeParse({...tool,sourceUrl}).success).toBe(false);
  }
});

it("RES-07 旧页私有不外泄，离线卡首次显式刷新取得真实编号，后续拒绝错误身份", async () => {
  const { library, github, binding } = await setup("---\ndraft: true\n---\n" + body);
  const rows = await library.list({binding});
  expect(rows.every(row=>row.private)).toBe(true);
  const item = rows.find(row=>row.bookmark?.name==="TheAlgorithms/Go")!;
  expect(item.bookmark?.repoId).toBeNull();
  const ref = {type:item.type,id:item.id};
  const edited = await library.update({binding,ref,version:item.version,description:"手写介绍",title:"我的算法"});
  const refreshed = await library.refresh({binding,ref,version:edited.version});
  expect(refreshed.bookmark).toMatchObject({repoId:111,stars:10,title:"我的算法",description:"手写介绍"});
  github.mockResolvedValueOnce({id:222,full_name:item.title,private:false,description:"",stargazers_count:1,forks_count:0});
  await expect(library.refresh({binding,ref,version:refreshed.version})).rejects.toThrow(/身份/);
});

it("RES-07 不接管相似路径，不改正式收藏及备注，不复活已移除项目", async () => {
  const { workspace, library, root, binding } = await setup();
  await writeFiles(root,{"docs/文章/开源项目收藏.md":body,"docs/文章/开源项目收藏/_index.md":body});
  await workspace.list();
  expect((await library.list({binding})).map(item=>item.type)).toEqual(["article"]);
  const saved = await library.bookmark({binding,url:"https://github.com/TheAlgorithms/Go",folder:"精选",note:"保留备注"});
  await writeFiles(root,{[key]:body});
  await workspace.list();
  const ref = {type:saved.type,id:saved.id};
  expect(await library.detail({binding,ref})).toMatchObject({version:saved.version,folder:"精选",bookmark:{note:"保留备注"}});
  const { token } = await library.impact({binding,ref,version:saved.version});
  await library.remove({binding,token,confirmed:true});
  await workspace.list();
  const remaining = (await library.list({binding})).filter(i=>i.type==="bookmark");
  expect(remaining).toHaveLength(2);
  expect(remaining.every(i=>i.bookmark?.kind==="link")).toBe(true);
  expect(await verifyInventory(new WorkspaceFiles(root,()=>{}))).toContain(".solobase/deleted/"+ref.id+".json");
});

it("RES-01 旧页导入不重复添加已保存的网址工具，保留原位置和私有状态", async () => {
  const { workspace, library, root, binding } = await setup();
  const saved = await workspace.save({binding,draft:{
    id:randomUUID(), type:"tool", title:"手绘工具", folder:"精选", private:true, body:"",
    skill:{scenario:"",inputs:"",result:"",steps:[],example:""},
    tool:{kind:"url",url:"https://excalidraw.com",sourceUrl:drawnix,purpose:"画图",platform:"",version:"",usage:"",output:""},
  }});
  await workspace.archive({binding,id:saved.id,version:saved.version});
  await writeFiles(root,{[key]:body+"\n## 工具库\n[来源]("+drawnix+")"});
  await workspace.list();
  const items = await library.list({binding});
  expect(items).toHaveLength(6);
  expect(items.find(row=>row.id===saved.id)).toMatchObject({title:"手绘工具",folder:"精选",private:true});
});

it("RES-01 同名异址工具全部保留，旧源上级私有，损坏或尚未写完的页可稍后重试", async () => {
  const { workspace, library, binding, root } = await setup("---\ndraft: true\n" + body);
  expect(await library.list({binding})).toHaveLength(0);
  for (const invalid of [
    "---\ndraft: {bad\n---\n"+body,
    Buffer.concat([Buffer.of(0xff), Buffer.from(body)]),
    "## 工具库\n",
  ]) {
    await writeFiles(root,{[key]:invalid});
    expect((await workspace.list()).problem).toBeUndefined();
    expect(await library.list({binding})).toHaveLength(0);
  }
  await writeFiles(root,{
    "docs/_index.md":"---\ndraft: true\n---\n",
    [key]:"---\ndraft: false\n---\n## 工具库\n[绘图](https://paint.test)\n[绘图](https://paint.test/v2)\n[换算](https://www.bejson.com/convert/filesize/)",
  });
  await workspace.list();
  const rows = await library.list({binding});
  expect(rows.map(row=>row.title).sort()).toEqual(["文件大小换算","绘图","绘图 (2)"]);
  expect(rows.every(row=>row.private)).toBe(true);
});

it("RES-07 全部已存在的链接也只导入一次，未刷新卡与其他仓库不得绑定为同一身份", async () => {
  const { workspace, library, binding, root } = await setup();
  const saved = await library.bookmark({binding,url:"https://github.com/Test/Go",folder:"精选"});
  await writeFiles(root,{[key]:"[学习](https://github.com/test/go)"});
  await workspace.list();
  const ref = {type:saved.type,id:saved.id};
  const { token } = await library.impact({binding,ref,version:saved.version});
  await library.remove({binding,token,confirmed:true});
  await workspace.list();
  expect(await library.list({binding})).toHaveLength(0);

  const other = await setup("[甲](https://github.com/a/go) [乙](https://github.com/b/go)");
  const [a,b] = await other.library.list({binding:other.binding});
  const refresh = (item:typeof a) => other.library.refresh({
    binding:other.binding,ref:{type:item.type,id:item.id},version:item.version,
  });
  expect((await refresh(a)).bookmark?.repoId).toBe(111);
  await expect(refresh(b)).rejects.toThrow(/身份/);
});

it("RES-07 旧版导入记录只补普通链接，保留已编辑内容，不复活已删仓库和工具", async () => {
  const { workspace,library,binding,root,github } = await setup();
  const original = await library.bookmark({binding,url:"https://example.com/books",title:"我的书",description:"手写简介"});
  await library.bookmark({binding,url:"https://old.example.org",title:"同名",folder:"其他"});
  const marker = ".solobase/legacy-links.json";
  await writeFiles(root,{
    [marker]: JSON.stringify({ version:"b".repeat(64) }),
    [key]: "---\ndraft: true\n---\n"+body+"\n[同名](https://reading.test/a) [同名](https://reading.test/b) [重复](https://reading.test/a)",
  });
  await workspace.list();
  const rows = await library.list({binding});
  expect(rows).toHaveLength(5);
  expect(rows.find(item=>item.id===original.id)).toMatchObject({title:"我的书",description:"手写简介",version:original.version});
  expect(rows.map(item=>item.title).sort()).toEqual(["另一个","同名","同名 (2)","同名 (3)","我的书"]);
  expect(rows.every(item=>item.bookmark?.kind==="link" && item.private)).toBe(true);
  expect(github).not.toHaveBeenCalled();
  const {id,type,version} = rows.find(item=>item.title==="另一个")!;
  const {token} = await library.impact({binding,ref:{id,type},version});
  await library.remove({binding,token,confirmed:true});
  await workspace.list();
  expect(await library.list({binding})).toEqual(rows.filter(row=>row.id!==id));
});
