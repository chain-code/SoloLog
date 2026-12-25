import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { silentLogger } from "../../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { readSource } from "../../src/library/publication.ts";
import { requireLegacyDelivery } from "../../src/git/isolation.ts";
import { allowedPath } from "../../src/upload/scope.ts";
import { commandInputs } from "../../src/contract/commands.ts";
import type { DraftInput, ResourceDetail } from "../../src/contract/index.ts";

let core:Core;
afterEach(async()=>{await core?.close();await cleanupTempDirs();});
async function setup(){
  const root=await makeVault({"docs/一.md":"文章"});
  const model=vi.fn(async()=>"初判结果");
  const dataDir=await tempDir();
  core=await createCore({mode:"test",dataDir,vaultPath:root,logger:silentLogger,projectModel:model,
    installProbe:async()=>({version:"test",skill:true,readOnlyAgent:true})});
  const {binding}=await core.workspace.list();
  await core.workspace.enable({binding,confirmed:true});
  return {root,binding,model,dataDir};
}

async function project(name:string){
  const root=await tempDir();
  const {ticket}=await core.projects.select(root);
  const {id}=await core.projects.bind({ticket,name});
  return {root,projectId:id};
}

async function store(binding:string,parts:Partial<DraftInput>){
  const draft:DraftInput={type:"skill",id:randomUUID(),title:"排查",folder:"",body:"",private:true,
    skill:{scenario:"故障",result:"结论",inputs:"编号",steps:["核对节点"],example:""},...parts};
  const {id,version}=await core.workspace.save({binding,draft});
  await core.workspace.archive({binding,id,version});
  return id;
}


it("CAP-01 私有旧文件保留，退出资料、任务命令和站点",async()=>{
  const {root,binding}=await setup();
  const id=randomUUID();
  const format=path.join(root,".solobase/format.json");
  await fs.writeFile(format,JSON.stringify({...JSON.parse(await fs.readFile(format,"utf8")),version:2}));
  const body="capabilities/"+id+"/CAPABILITY.md";
  const extra=".solobase/capabilities/"+id+".json";
  for(const key of [body,extra]){
    await fs.mkdir(path.dirname(path.join(root,key)),{recursive:true});
    await fs.writeFile(path.join(root,key),"私有旧资料");
    expect(allowedPath(key)).toBe(false);
  }
  expect(allowedPath("skills/"+id+"/SKILL.md")).toBe(true);
  expect(allowedPath(".solobase/format.json")).toBe(true);
  expect(allowedPath("skills/"+id+"/.env")).toBe(false);
  expect(allowedPath("docs/../capabilities/"+id+"/CAPABILITY.md")).toBe(false);
  const files=new WorkspaceFiles(root,()=>{});
  const keys=await verifyInventory(files);
  expect(keys).not.toContain(body);
  expect(keys).not.toContain(extra);
  expect(JSON.stringify([...(await readSource(files)).all.values()])).not.toContain("私有旧资料");
  await expect(requireLegacyDelivery(root)).rejects.toThrow();
  expect(Object.keys(commandInputs).filter(k=>/^(capabilities\.|projects\.adopt|runs\..*Task)/.test(k))).toEqual([]);
  expect(core).not.toHaveProperty("capabilities");
  await store(binding,{title:"仍可收录"});
  expect(await fs.readFile(path.join(root,body),"utf8")).toBe("私有旧资料");
});
const original=({type,id}:ResourceDetail)=>({type,id});
function files(binding:string){
  const key=(row:ResourceDetail)=>({binding,ref:original(row),version:row.version});
  const read=async(row:ResourceDetail,path:string)=>(await core.library.file({...key(row),path})).text!;
  const write=(row:ResourceDetail,path:string,text:string)=>core.library.update({...key(row),fileChange:{action:"write",path,text}});
  const create=(type:"agent"|"skill"|"workflow",title:string,folder="")=>core.library.createAbility({binding,type,title,folder});
  return {create,read,write,key};
}
async function taskFixture(){
  const {binding,model}=await setup();
  return {task:{binding,input:"检查任务"},model,...files(binding)};
}
it("CAP-01 文件树中的 Skill 正文用于预览、模型输入",async()=>{
  const {task,create,read,write,model}=await taskFixture();
  const row=await create("skill","checkpoint");
  const skill=await write(row,"SKILL.md",await read(row,"SKILL.md")+"找出积压最久的分区");
  const plan=await core.runs.prepare({...files(task.binding).key(skill),input:task.input,references:[]});
  expect(plan.steps[0].action).toContain("找出积压最久的分区");
  const advance=(token:string)=>core.runs.step({binding:task.binding,token,step:0,input:task.input,confirmed:true});
  await advance(plan.token);
  expect(JSON.stringify(model.mock.calls[0])).toContain("找出积压最久的分区");
});
it("CAP-01 角色按接收方读取指令，执行与安装一致，不从正文推断权限",async()=>{
  const {task,create,read,write,model,key}=await taskFixture();
  const row=await create("agent","review");
  const one=await write(row,"review.md",await read(row,"review.md")+"仅供甲方复核");
  const two=await write(one,"review.toml",'name="review"\ndescription="职责"\ndeveloper_instructions="仅供乙方复核"');
  const draft=two.draft!;
  draft.agent!.permissions=["read"];
  const agent=await core.library.update({...key(two),draft});
  const {binding}=task;
  const a=await core.runs.prepare({...key(agent),input:task.input,references:[]});
  await core.runs.step({binding,token:a.token,step:0,input:task.input,confirmed:true});
  expect(JSON.stringify(model.mock.calls[0])).toContain("仅供甲方复核");
  expect(JSON.stringify(model.mock.calls[0])).not.toContain("仅供乙方复核");
  const {projectId,root}=await project("复核");
  for(const [client,expected] of [["claude","仅供甲方复核"],["codex","仅供乙方复核"]] as const){
    const plan=await core.install.plan({binding,projectId,client,ref:{type:"agent",id:agent.id}});
    await core.install.confirm({ticket:plan.ticket,confirmed:true});
    expect(await fs.readFile(path.join(root,plan.paths[0]),"utf8")).toContain(expected);
  }
});

it("CAP-01 workflow.json 的线性步骤成为人工核对计划，未知行为拒绝执行且可继续编辑",async()=>{
  const {task,create,read,write,key}=await taskFixture();
  const row=await create("workflow","pipeline");
  const flow=JSON.parse(await read(row,"workflow.json"));
  flow.do.push({second:{set:{status:"已查分区"}}});
  const saved=await write(row,"workflow.json",JSON.stringify(flow));
  const plan=await core.runs.prepare({...key(saved),input:task.input,references:[]});
  expect(plan.blocked).toEqual([]);
  expect(plan.steps).toHaveLength(2);
  expect(plan.steps[1]).toMatchObject({action:expect.stringContaining("已查分区"),executor:null});
  flow.do.push({external:{call:"http"}});
  const unsupported=await write(saved,"workflow.json",JSON.stringify(flow));
  const denied=await core.runs.prepare({...key(unsupported),input:"问题",references:[]});
  expect(denied.blocked.join()).toMatch(/不支持.*external/);
  expect(await read(unsupported,"workflow.json")).toContain("external");
});
it("CAP-01 原有 YAML 和指令编辑仍可重读，附加 JSON 不接管原件",async()=>{
  const {binding}=await setup();
  const id=await store(binding,{type:"agent",title:"旧角色",agent:{
    role:"初查",instructions:"判断分区",permissions:[],dependencies:[],example:"",
  }});
  const {read,write,key}=files(binding);
  const agent=await core.library.detail({binding,ref:{type:"agent",id}});
  await expect(write(agent,"agent.yaml","title: ''")).rejects.toThrow(/名称/);
  const body=await read(agent,"agent.yaml");
  const changed=await write(agent,"agent.yaml",body.replace("初查","对照核实"));
  const next=await write(changed,"instructions.md","保留原始证据");
  expect(next.draft?.agent).toMatchObject({role:"对照核实",instructions:"保留原始证据"});
  const workflow=await store(binding,{type:"workflow",title:"旧流程",workflow:{goal:"分配",input:"任务编号",
    steps:[{executor:null,action:"核对资料",output:"确认"}]}});
  const flow=await core.library.detail({binding,ref:{type:"workflow",id:workflow}});
  const updated=await write(flow,"workflow.yaml",(await read(flow,"workflow.yaml")).replace("核对资料","核对提交"));
  const extra=await core.library.update({...key(updated),fileChange:{action:"create",path:"workflow.json"}});
  expect(extra.executionFiles).toBeUndefined();
  const plan=await core.runs.prepare({...key(extra),input:"排查",references:[]});
  expect(plan.steps[0].action).toBe("核对提交");
  expect(await core.library.searchAbilityFiles({binding,keyword:"  "})).toEqual([]);
});

it("CAP-01 缺少专用角色文件时不把其他客户端的指令发给接收方",async()=>{
  const {create,write,model}=await taskFixture();
  const agent=await create("agent","review");
  await expect(write(agent,"review.toml","name='name'")).rejects.toThrow(/指令/);
  await expect(write(agent,"review.md","---\nname: demo\ndescription: x\n---\n ")).rejects.toThrow(/指令/);
  expect(model).not.toHaveBeenCalled();
});
