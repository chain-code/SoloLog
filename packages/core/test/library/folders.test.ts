import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import type { DraftInput, ResourceRef } from "../../src/contract/index.ts";
import type { ResourceFolder } from "../../src/contract/library.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { silentLogger } from "../../src/logger.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

let current: Core;
afterEach(async () => {
  vi.restoreAllMocks();
  await current.close();
  await cleanupTempDirs();
});

async function setup() {
  const root = await makeVault();
  current = await createCore({ vaultPath:root, mode:"test", dataDir:await tempDir(), logger:silentLogger });
  const { library,workspace } = current;
  const scope = { binding:(await workspace.list()).binding };
  await workspace.enable({ ...scope,confirmed:true });
  const branch = (folder:string,type:ResourceFolder["type"]="skill") => ({ ...scope,type,folder });
  const create = (name:string,parent="",type:ResourceFolder["type"]="skill") =>
    library.createFolder({ ...scope,type,parent,name });
  const archive = async (folder:string,title="资料",fields:Partial<DraftInput>={}) => {
    const draft:DraftInput = {
      type:"skill", id:randomUUID(), title, folder, private:false, body:"",
      skill:{ scenario:"排障", inputs:"", result:"", steps:["复现"], example:"" }, ...fields,
    };
    const { id,version } = await workspace.save({ ...scope,draft });
    await workspace.archive({ ...scope,id,version });
    return { id,type:draft.type };
  };
  const detail = (ref:ResourceRef) => library.detail({ ...scope,ref });
  const change = async (folder:string,action:"keep"|"delete",type:ResourceFolder["type"]="skill") => {
    const address = branch(folder,type);
    const { version } = await library.folderImpact(address);
    return library.changeFolder({ ...address,action,confirmed:true,version });
  };
  return { root,library,scope,branch,create,archive,detail,change };
}

it("WS-07 隐式目录改名、跨父级移动和移回根目录，保留空分支、身份与继承私有", async () => {
  const { root,library,scope,create,archive,detail,branch } = await setup();
  await create("内部");
  await create("公开");
  await create("内部","","agent");
  await writeFiles(root,{".solobase/categories/skills/内部/_index.json":'{"private":true}'});
  const item = await archive("内部/工具集/编码");
  const direct = await archive("内部/工具集");
  const neighbor = await archive("内部/工具集外");
  await create("空","内部/工具集");
  expect(await library.changeFolder({ ...branch("内部/工具集"),action:"rename",name:" 新名 " })).toEqual({folder:"内部/新名"});
  expect(await library.changeFolder({ ...branch("内部/新名"),action:"move",parent:"公开" })).toEqual({folder:"公开/新名"});
  expect(await detail(item)).toMatchObject({ ...item,folder:"公开/新名/编码",inherited:true,private:false });
  expect(await detail(direct)).toMatchObject({ folder:"公开/新名",inherited:true,private:false });
  expect(await library.changeFolder({ ...branch("公开/新名"),action:"move",parent:"" })).toEqual({folder:"新名"});
  expect(await detail(item)).toMatchObject({ folder:"新名/编码",inherited:true });
  expect(await detail(neighbor)).toMatchObject({ folder:"内部/工具集外" });
  expect(await library.folders(scope)).toEqual(expect.arrayContaining([
    {type:"skill",folder:"新名/空",private:true},{type:"agent",folder:"内部",private:false},
  ]));
  await verifyInventory(new WorkspaceFiles(root,()=>{}));
});

it("WS-07 私有目录移除时提一级，直属资源保留私有，子目录仍限制公开", async () => {
  const { root,library,scope,create,archive,detail,branch,change } = await setup();
  await create("资料");
  await create("空","资料");
  await writeFiles(root,{".solobase/categories/skills/资料/_index.json":'{"private":true}'});
  const direct = await archive("资料");
  const nested = await archive("资料/子/深层");
  expect(await library.folderImpact(branch("资料"))).toMatchObject({ resources:2,folders:3,hasContent:true });
  expect(await change("资料","keep")).toEqual({folder:""});
  expect(await detail(direct)).toMatchObject({folder:"",private:true,inherited:false});
  expect(await detail(nested)).toMatchObject({folder:"子/深层",private:false,inherited:true});
  expect(await library.folders(scope)).toEqual(expect.arrayContaining([
    {type:"skill",folder:"子",private:true},{type:"skill",folder:"空",private:true},
  ]));
  expect(await library.folderImpact(branch("空"))).toMatchObject({resources:0,folders:0,hasContent:false});
  await change("空","delete");
  await expect(library.folderImpact(branch("空"))).rejects.toThrow(/目录/);
});

it("WS-07 同级不得合并目录或同名资源，禁止越界、根操作、移入自身或移动到失效父级", async () => {
  const { library,branch,create,archive,change,detail } = await setup();
  const item = await archive("开/目录","重名");
  await archive("开","重名");
  const current = branch("开/目录");
  expect((await library.folderImpact(current)).keepProblem).toMatch(/同名/);
  await expect(change("开/目录","keep")).rejects.toThrow(/同名/);
  await create("外");
  await create("目录","外");
  await create("X","开");
  await create("x","开/目录");
  for (const parent of ["开/目录","开/目录/x","无","外","../"]) {
    await expect(library.changeFolder({ ...current,action:"move",parent })).rejects.toThrow();
  }
  for (const name of ["x","../其他","A/B",""]) {
    await expect(library.changeFolder({ ...current,action:"rename",name })).rejects.toThrow();
  }
  await expect(library.folderImpact(branch(""))).rejects.toThrow();
  await expect(library.changeFolder({ ...branch(""),action:"rename",name:"根" })).rejects.toThrow();
  expect(await detail(item)).toMatchObject({folder:"开/目录"});
  await change("开/目录","delete");
  expect(await library.folderImpact(branch("开"))).toMatchObject({resources:1,folders:1});
});

it("WS-07 只有子目录时按非空处理，提升撞名拒绝，移走最后一个子项后保留父层", async () => {
  const { library,branch,create,change,archive } = await setup();
  await create("上");
  await create("同名");
  await create("同名","上");
  expect(await library.folderImpact(branch("上"))).toMatchObject({
    resources:0,folders:1,hasContent:true,keepProblem:expect.stringMatching(/同名/),
  });
  await expect(change("上","keep")).rejects.toThrow(/同名/);
  await change("同名","delete");
  await change("上","keep");
  expect(await library.folderImpact(branch("同名"))).toMatchObject({ hasContent:false });
  await archive("旧/子");
  await library.changeFolder({ ...branch("旧/子"),action:"move",parent:"" });
  expect(await library.folderImpact(branch("旧"))).toMatchObject({hasContent:false});
});

it("WS-07 PUB-01 不改名与其他路径仅大小写不同的私有目录，防止脱离祖先限制", async () => {
  const { root,library,branch,archive,detail } = await setup();
  await writeFiles(root,{".solobase/categories/skills/Private/_index.json":'{"private":true}'});
  const item = await archive("private/子");
  await expect(library.changeFolder({ ...branch("Private"),action:"rename",name:"新版" })).rejects.toThrow(/重名|同名|大小写/);
  expect(await detail(item)).toMatchObject({folder:"private/子"});
  expect(await library.folderImpact(branch("Private"))).toBeDefined();
});

it("WS-07 RES-09 删除前复验影响、版本和确认，外部依赖阻止整删，保留上移仍可用", async () => {
  const { library,branch,archive,detail,create,change } = await setup();
  const first = await archive("开发/一");
  const second = await archive("开发/二");
  const address = branch("开发");
  const prev = await library.folderImpact(address);
  const remove = { ...address,action:"delete" as const,confirmed:true as const,version:prev.version };
  await create("新增","开发");
  await expect(library.changeFolder(remove)).rejects.toThrow(/变化/);
  const before = await library.folderImpact(address);
  const agent = await archive("开发","角色",{type:"agent",agent:{
    role:"审核",instructions:"执行",example:"",permissions:[],dependencies:[second],
  }});
  await expect(library.changeFolder({ ...remove,version:before.version })).rejects.toThrow(/变化|依赖/);
  expect((await library.folderImpact(address)).items).toContainEqual(expect.objectContaining({
    blocked:true,links:[expect.objectContaining({incoming:true,kind:"dependency",target:agent})],
  }));
  await expect(change("开发","delete")).rejects.toThrow(/依赖/);
  expect(await detail(first)).toMatchObject({folder:"开发/一"});
  await change("开发","keep");
  expect(await detail(second)).toMatchObject({folder:"二"});
  expect(await detail(agent)).toMatchObject({dependencies:[second]});
});

it("WS-07 LINK-01 批量删除按目标区分正文引用，预览后新增引用必须重新确认", async () => {
  const { root,library,branch,archive } = await setup();
  await archive("开发","检查");
  await archive("开发","复查");
  const address = branch("开发");
  const previous = await library.folderImpact(address);
  await writeFiles(root,{"docs/开发/文章.md":"[使用](/skills/开发/检查/) [失效](/skills/开发/失效/) [无关](./other.md)"});
  const preview = await library.folderImpact(address);
  expect(preview.items.find(row=>row.title==="检查")).toMatchObject({
    links:[{incoming:true,kind:"body",path:"开发/文章.md"}],blocked:false,
  });
  expect(preview.items.find(row=>row.title==="复查")?.links).toEqual([]);
  await expect(library.changeFolder({ ...address,action:"delete",confirmed:true,version:previous.version })).rejects.toThrow(/变化/);
});

it("WS-07 RES-09 整删写删除凭据，保留手动引用为失效，不触及同路径其他库", async () => {
  const { root,library,scope,detail,archive,change,branch } = await setup();
  const link = await library.bookmark({ ...scope,url:"https://example.org",folder:"来源/原件",title:"参考书" });
  const ref = { type:"bookmark" as const,id:link.id };
  const other = await archive("来源/原件");
  await library.link({ ...scope,ref:other,target:ref,reason:"补充" });
  await library.changeFolder({ ...branch("来源","bookmark"),action:"rename",name:"书单" });
  expect(await detail(ref)).toMatchObject({folder:"书单/原件",bookmark:link.bookmark});
  expect((await library.folderImpact(branch("书单","bookmark"))).items).toContainEqual(expect.objectContaining({
    title:"参考书",blocked:false,links:[expect.objectContaining({kind:"manual",reason:"补充"})],
  }));
  await change("书单","delete","bookmark");
  await expect(detail(ref)).rejects.toThrow();
  expect(await library.links({ ...scope,ref:other })).toMatchObject([{ missing:true }]);
  expect(await verifyInventory(new WorkspaceFiles(root,()=>{}))).toContain(".solobase/deleted/"+ref.id+".json");
});

it("WS-07 RES-09 删除整个子树的受管包与空目录，中途故障无半写结果", async () => {
  const { root,library,scope,branch,change,archive,detail,create } = await setup();
  const item = await archive("合集");
  const child = await archive("合集/子");
  await create("空","合集");
  const previous = await library.folderImpact(branch("合集"));
  vi.spyOn(WorkspaceFiles.prototype,"create").mockRejectedValueOnce(new Error("故障"));
  await expect(change("合集","delete")).rejects.toThrow();
  expect(await library.folderImpact(branch("合集"))).toEqual(previous);
  expect(await detail(item)).toMatchObject({folder:"合集"});
  expect(await detail(child)).toMatchObject({folder:"合集/子"});
  await change("合集","delete");
  expect(await library.list(scope)).toEqual([]);
  expect(await library.folders(scope)).toEqual([]);
  const entries = await verifyInventory(new WorkspaceFiles(root,()=>{}));
  for (const {id} of [item,child]) expect(entries).toContain(".solobase/deleted/"+id+".json");
});

it("WS-07 RES-01 RES-07 工具和收藏的实际位置跟随目录，不留旧文件", async () => {
  const { root,library,scope,branch,archive,detail,change } = await setup();
  const card = await library.bookmark({ ...scope,url:"https://read.example.org",folder:"旧/子",title:"书册" });
  const item = await archive("旧/子","文具",{type:"tool",tool:{
    kind:"url",url:"https://draw.example.org",purpose:"画图",platform:"",version:"",usage:"",output:"",
  }});
  const keys = async () => verifyInventory(new WorkspaceFiles(root,()=>{}));
  for (const type of ["tool","bookmark"] as const) {
    await library.changeFolder({ ...branch("旧",type),action:"rename",name:"新" });
  }
  expect(await keys()).toEqual(expect.arrayContaining(["tools/新/子/文具/tool.yaml","bookmarks/新/子/书册.json"]));
  await change("新","keep","tool");
  await change("新","keep","bookmark");
  expect(await keys()).toEqual(expect.arrayContaining(["tools/子/文具/tool.yaml","bookmarks/子/书册.json"]));
  expect(await detail(item)).toMatchObject({folder:"子",tool:{purpose:"画图"}});
  expect(await detail({type:"bookmark",id:card.id})).toMatchObject({folder:"子",bookmark:card.bookmark});
  await change("子","delete","tool");
  await change("子","delete","bookmark");
  expect((await keys()).filter(key=>/^(tools|bookmarks)\//.test(key))).toEqual([]);
});
