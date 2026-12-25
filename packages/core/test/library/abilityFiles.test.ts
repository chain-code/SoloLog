import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { parse } from "smol-toml";
import { createCore, type Core } from "../../src/context.ts";
import type { ResourceDetail, AbilityChange } from "../../src/contract/index.ts";
import { silentLogger } from "../../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

let core: Core;
afterEach(async () => {
  await core.close();
  await cleanupTempDirs();
});

async function setup(){
  const root = await makeVault();
  core = await createCore({vaultPath:root, mode:"test", dataDir:await tempDir(), logger:silentLogger});
  const {workspace,library}=core;
  const {binding}=await workspace.list();
  await workspace.enable({binding,confirmed:true});
  const key=({type,id,version}:ResourceDetail)=>({binding,ref:{type,id},version});
  const create=(type:"skill"|"agent"|"workflow",title:string,folder="")=>library.createAbility({binding,type,title,folder});
  const read=async (row:ResourceDetail,path:string)=>(await library.file({...key(row),path})).text!;
  const change=(row:ResourceDetail,fileChange:AbilityChange)=>library.update({...key(row),fileChange});
  return {create,read,change,binding,library};
}

it("CAP-01 只填名称，创建私有 Skill、两种角色文件和 Open Workflow JSON", async()=>{
  const {create,read,library,binding}=await setup();
  await library.createFolder({binding,type:"skill",parent:"",name:"发布"});
  const item=await create("skill","版本检查","发布");
  expect(item).toMatchObject({title:"版本检查",private:true,folder:"发布",fileNames:["SKILL.md"]});
  expect(await read(item,"SKILL.md")).toMatch(/name: .+\ndescription: .+[\s\S]+# 版本检查/);
  await expect(create("skill","版本检查","发布")).rejects.toThrow(/同名/);
  const agent=await create("agent","Release check");
  expect(await read(agent,"release-check.md")).toContain("description:");
  expect(parse(await read(agent,"release-check.toml"))).toMatchObject({name:"release-check",developer_instructions:expect.stringContaining("Release check")});
  const flow=await create("workflow","版本检查");
  expect(JSON.parse(await read(flow,"workflow.json"))).toMatchObject({document:{dsl:"1.1.0",title:"版本检查"},do:[{initialize:{set:{input:"\u0024{ . }"}}}]});
  expect((await library.list({binding})).filter(row=>row.type!=="article")).toHaveLength(3);
});

it("CAP-01 RES-09 文件变更复核版本、目录、保留入口与未修改的文件",async()=>{
  const {create,read,change,library,binding}=await setup();
  const old=await create("skill","报告");
  const raw=await read(old,"SKILL.md");
  const dir=await change(old,{action:"mkdir",path:"data"});
  expect((await library.detail({binding,ref:{id:old.id,type:"skill"}})).directories).toEqual(["data"]);
  await expect(change(old,{action:"create",path:"stale.md"})).rejects.toThrow();
  const added=await change(dir,{action:"create",path:"data/test.json"});
  expect(await read(added,"data/test.json")).toBe("{}");
  await expect(change(added,{action:"write",path:"data/test.json",text:"{"})).rejects.toThrow(/JSON/);
  await expect(change(added,{action:"create",path:"../escape.json"})).rejects.toThrow();
  await expect(change(added,{action:"create",path:"DATA/Test.json"})).rejects.toThrow();
  await expect(change(added,{action:"remove",path:"SKILL.md"})).rejects.toThrow();
  const edited=await change(added,{action:"write",path:"data/test.json",text:"[1,2]"});
  const moved=await change(edited,{action:"move",path:"data",to:"reports"});
  const saved=await change(moved,{action:"write",path:"SKILL.md",text:raw+"新步骤"});
  expect(await read(saved,"SKILL.md")).toBe(raw+"新步骤");
  expect(await read(saved,"reports/test.json")).toBe("[1,2]");
  const removed=await change(saved,{action:"remove",path:"reports/test.json"});
  expect(removed.fileNames).toEqual(["SKILL.md"]);
});

it("CAP-01 角色原文与工作流配置修改后可重读，不能覆盖已有文件",async()=>{
  const {create,read,change}=await setup();
  const agent=await create("agent","review");
  const raw=await read(agent,"review.md");
  const next=await change(agent,{action:"write",path:"review.md",text:raw+"核对提交"});
  expect(await read(next,"review.md")).toBe(raw+"核对提交");
  await expect(change(next,{action:"move",path:"review.md",to:"review.toml"})).rejects.toThrow();
  const flow=await create("workflow","work");
  const json=JSON.parse(await read(flow,"workflow.json"));
  json.document.title="任意配置";
  const saved=await change(flow,{action:"write",path:"workflow.json",text:JSON.stringify(json)});
  expect(JSON.parse(await read(saved,"workflow.json"))).toEqual(json);
});

it("CAP-01 文件正文搜索仅回传命中路径，角色改名保留编辑的指令",async()=>{
  const {create,read,change,library,binding}=await setup();
  const agent=await create("agent","Review files");
  const raw=await read(agent,"review-files.md");
  const next=await change(agent,{action:"write",path:"review-files.md",text:raw+"\nInspect ReleaseLog"});
  const renamed=await library.update({binding,ref:{id:agent.id,type:"agent"},version:next.version,title:"Review changes"});
  expect(renamed.fileNames).toContain("review-changes.md");
  expect(await read(renamed,"review-changes.md")).toContain("Inspect ReleaseLog");
  expect(parse(await read(renamed,"review-changes.toml")).name).toBe("review-changes");
  expect(await library.searchAbilityFiles({binding,keyword:"releaselog"})).toContainEqual({id:agent.id,path:"review-changes.md"});
  expect(await library.searchAbilityFiles({binding,keyword:"  "})).toEqual([]);
  const flow=await create("workflow","Before");
  const after=await library.update({binding,ref:{id:flow.id,type:"workflow"},version:flow.version,title:"After"});
  expect(JSON.parse(await read(after,"workflow.json")).document).toMatchObject({name:"after",title:"After"});
});

it("CAP-01 旧 Skill 改目录名后继续编辑，保留原有的文件头和显示名",async()=>{
  const {create,read,change,library,binding}=await setup();
  const item=await create("skill","check-env");
  const ref={type:"skill" as const,id:item.id};
  const body="---\nname: check-env\ndescription: 核对部署\n---\n\n核对环境";
  const imported=await library.update({binding,ref,version:item.version,draft:{...item.draft!,body}});
  const renamed=await library.update({binding,ref,version:imported.version,title:"环境检查"});
  expect(renamed.title).toBe("环境检查");
  expect(await read(renamed,"SKILL.md")).toBe(body);
  const saved=await change(renamed,{action:"write",path:"SKILL.md",text:body+"。"});
  expect(saved.title).toBe("环境检查");
  expect(await read(saved,"SKILL.md")).toBe(body+"。");
});

it("CAP-01 必需客户端文件不能删成隐藏的默认配置，普通附件仍可维护",async()=>{
  const {create,change,library,binding}=await setup();
  for(const [type,path] of [["agent","review.md"],["workflow","workflow.json"]] as const){
    const row=await create(type,"review");
    await expect(change(row,{action:"remove",path})).rejects.toThrow(/必需/);
    await expect(library.update({binding,version:row.version,ref:{type,id:row.id},removeFiles:[path]})).rejects.toThrow(/必需/);
    const added=await change(row,{action:"create",path:"note.md"});
    expect((await change(added,{action:"remove",path:"note.md"})).fileNames).toEqual(row.fileNames);
  }
});

it("CAP-01 正文搜索和文件树使用相同的原件清单，不返回隐藏的兼容定义",async()=>{
  const {create,library,binding}=await setup();
  const flow=await create("workflow","核对定义");
  const hits=await library.searchAbilityFiles({binding,keyword:"核对定义"});
  expect(hits).toEqual([{id:flow.id,path:"workflow.json"}]);
});

it("CAP-01 三类中文展示信息独立保存，入口和附件逐字保留，冲突不覆盖",async()=>{
  const {create,read,library,binding,change}=await setup();
  for(const type of ["skill","agent","workflow"] as const){
    const item=await create(type,"api-diff");
    const ref={type,id:item.id};
    const abilityInfo={title:"接口变更对比",description:"检查不兼容的字段变更。"};
    const original=await Promise.all(item.fileNames.map(f=>read(item,f)));
    const args={binding,ref,version:item.version,abilityInfo};
    const saved=await library.update(args);
    expect(saved.abilityInfo).toEqual(abilityInfo);
    expect(saved.title).toBe("api-diff");
    expect(saved.fileNames).toEqual(item.fileNames);
    expect(await Promise.all(saved.fileNames.map(f=>read(saved,f)))).toEqual(original);
    await expect(library.update(args)).rejects.toMatchObject({code:"conflict"});
    const added=await change(saved,{action:"create",path:"参考.md"});
    const changed=await change(added,{action:"write",path:"参考.md",text:"三个例子"});
    expect(changed.abilityInfo).toEqual(abilityInfo);
    expect((await library.list({binding})).find(i=>i.id===item.id)?.abilityInfo).toEqual(abilityInfo);
    const other=await create(type,"another");
    await expect(library.update({binding,ref:{type,id:other.id},version:other.version,abilityInfo})).rejects.toThrow(/同名/);
    const moved=await library.update({binding,ref,version:changed.version,folder:"开发"});
    expect(moved.abilityInfo).toEqual(abilityInfo);
    expect(await read(moved,"参考.md")).toBe("三个例子");
  }
});

it("CAP-01 新建可填用途，未配置 AI 时仍可手动编辑",async()=>{
  const {binding,library}=await setup();
  const row=await library.createAbility({binding,type:"skill",title:"review",folder:"",description:"审阅代码。"});
  expect(row.abilityInfo?.description).toBe("审阅代码。");
  await expect(library.summarizeAbility({binding,ref:{type:"skill",id:row.id},version:row.version})).rejects.toMatchObject({code:"not_configured"});
});

it("CAP-01 RES-09 撤销配套文件、整项和目录的移动或删除，冲突保留后续修改",async()=>{
  const {binding,library,create,change,read}=await setup();
  const first=await create("skill","review");
  const ref={type:first.type,id:first.id};
  const current=()=>library.detail({binding,ref});
  const added=await change(first,{action:"create",path:"note.md"});
  const ready=await change(added,{action:"write",path:"note.md",text:"检查清单"});
  const undoToken=randomUUID();
  const undo=()=>library.undoAbility({binding,token:undoToken});
  const args={binding,ref,version:ready.version,undoToken};
  await library.update({...args,fileChange:{action:"remove",path:"note.md"}});
  await expect(library.undoAbility({binding,token:randomUUID()})).rejects.toThrow();
  await undo();
  expect(await read(await current(),"note.md")).toBe("检查清单");
  await expect(undo()).rejects.toThrow();
  const impact=await library.impact(args);
  await library.remove({binding,token:impact.token,confirmed:true,undoToken});
  await expect(current()).rejects.toThrow();
  await undo();
  expect((await current()).version).toBe(ready.version);
  await library.createFolder({binding,type:"skill",parent:"",name:"收件"});
  const placed=await library.update({...args,folder:"收件"});
  await library.changeFolder({binding,type:"skill",folder:"收件",action:"rename",name:"整理",undoToken});
  expect((await current()).folder).toBe("整理");
  await undo();
  expect((await current()).folder).toBe("收件");
  const moved=await library.update({...args,version:placed.version,folder:""});
  const newer=await change(moved,{action:"write",path:"note.md",text:"后来的修改"});
  await expect(undo()).rejects.toThrow();
  expect(await read(newer,"note.md")).toBe("后来的修改");
});
