import { randomUUID } from "node:crypto";
import { readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LIBRARIES } from "../../src/contract/libraries.ts";
import { settingsSchema } from "../../src/contract/settings.ts";
import { baseline, removals, saveBaseline } from "../../src/publish/baseline.ts";
import { createPublication } from "../../src/publish/service.ts";
import { snapshot } from "../../src/publish/snapshot.ts";
import { complete, deliver, deployment, localPublication, type Target } from "../../src/publish/target.ts";
import { runJob } from "../jobRun.ts";
import { initFormat } from "../../src/vault/format.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

vi.mock("../../src/publish/identity.ts",()=>({identity:async()=>({revision:"1",theme:{version:"v1",hextra:"hextra"}})}));
vi.mock("../../src/settings/vaultCheck.ts",()=>({checkConnections:async (settings:unknown)=>settings}));
vi.mock("../../src/publish/target.ts",()=>({localPublication:vi.fn(),deployment:vi.fn(),deliver:vi.fn(),complete:vi.fn()}));
vi.mock("../../src/publish/build.ts",()=>({
  buildSite:async (_job:unknown,_plan:unknown,send:(root:string,files:object)=>Promise<unknown>)=>send("output",{}),
}));
afterEach(cleanupTempDirs);

async function setup() {
  const root = await makeVault({"docs/one.md":"内容"});
  const files = new WorkspaceFiles(root,()=>{});
  const source = await initFormat(root,files.check);
  const dataDir = await tempDir();
  const deployRepoPath = await tempDir();
  const settings = settingsSchema.parse({vaultPath:root,deployRepoPath,hugoProjectPath:await tempDir()});
  const target:Target = {identity:"root",root:deployRepoPath,head:"last",tip:"last",pending:null,
    remote:"origin",branch:"main",algorithm:"sha1",receipt:"",files:{"index.html":"abc","docs/old/index.html":"old","index.json":"def"}};
  vi.mocked(deployment).mockResolvedValue(target);
  const binding = randomUUID();
  const publish = createPublication({dataDir,themePath:"",settings:()=>settings,access:(_,action)=>action(files,"")});
  const request = {binding,selected:LIBRARIES.map(item=>item.key)};
  return {publish,request,files,source,target,dataDir,settings};
}

it("PUB-02 上次记录逐项绑定来源、目标、提交及文件摘要，拒绝破损与缺项",async()=>{
  const {files,source,target,dataDir,publish,request} = await setup();
  const {record} = await snapshot(files,["docs"]);
  const read = (patch:Partial<Target>)=>baseline(dataDir,source,{...target,...patch});
  expect(await read({})).toBeUndefined();
  await saveBaseline(dataDir,target,{head:target.head,files:target.files,source,record,target:target.identity,revision:"0"});
  await saveBaseline(dataDir,target,{head:target.head,files:target.files,source,record,target:target.identity,revision:"0"});
  expect((await read({}))?.record).toEqual(record);
  vi.mocked(localPublication).mockResolvedValue(target);
  const id = record.batch.articles.find(item=>item.id)!.id!;
  expect(await publish.published(source,{type:"article",id})).toBe(true);
  expect(await publish.published(source,{type:"tool",id})).toBe(false);
  expect(await publish.published("other",{type:"tool",id})).toBeUndefined();
  expect((await publish.review(request)).appearance).toBe(true);
  for (const patch of [{head:"other"},{tip:"other"},{files:{}},{identity:"other"},{branch:"other"}]) {
    expect(await read(patch)).toBeUndefined();
  }
  const prior = {head:target.head,files:target.files};
  expect((await read({prior,head:"pending",files:{}}))?.record).toEqual(record);
  expect(await read({prior,head:"pending",tip:"other"})).toBeUndefined();
  const root = path.join(dataDir,"publication");
  const location = path.join(root,(await readdir(root))[0]);
  const value = await readFile(location,"utf8");
  await writeFile(location,value.replace('"version":1','"version":2'));
  expect(await read({})).toBeUndefined();
  await writeFile(location,value.replace("内容","改动"));
  expect(await read({})).toBeUndefined();
  await writeFile(location,"{");
  expect(await read({})).toBeUndefined();
  expect(removals(target.files,record,true).removed).toEqual(["docs/old/index.html","index.json"]);
  expect(()=>removals({".env":"ignored"},record,false)).toThrow(/归属/);
  const old = "search."+"0".repeat(64)+".json";
  expect(removals({[old]:"0".repeat(64)},record,false).stale).toEqual([old]);
  expect(removals({[old]:"0".repeat(64)},record,true).removed).toEqual([]);
  expect(removals({"CNAME":"host","logo.png":"abc","sky.svg":"def"},record,false).stale).toEqual([]);
  expect(removals({["js/reading."+"0".repeat(64)+".js"]:"0".repeat(64)},record,false).stale).toEqual([]);
  expect(removals({"public/docs/a.png":"img","sitemap.xml":"xml"},record,false).stale).toEqual(["public/docs/a.png","sitemap.xml"]);
  expect(()=>removals({["js/reading."+"0".repeat(64)+".js"]:"abc"},record,false)).toThrow(/摘要/);
});

it("PUB-02 全选也不代替另行重审，旧产物清理必须逐项确认",async()=>{
  const {publish,request,settings,files} = await setup();
  const blocked = await publish.review(request);
  expect(blocked).toMatchObject({ticket:"",fullReview:true});
  expect(blocked.previous).toHaveLength(3);
  await expect(publish.review({...request,selected:["docs"],fullReview:true})).rejects.toThrow(/全站/);
  const plan = await publish.review({...request,fullReview:true});
  expect(plan.fullReview).toBe(false);
  expect(plan.notice).toContain("已切换至全站更新");
  expect(plan.stale).toEqual(["docs/old/index.html","index.json"]);
  const approval = {binding:request.binding,confirmed:true as const,ticket:plan.ticket,clean:[...plan.stale]};
  plan.stale.pop();
  expect(()=>publish.spec({...approval,clean:plan.stale})).toThrow();
  expect(()=>publish.spec({...approval,binding:randomUUID()})).toThrow();
  expect(()=>publish.spec({...approval,ticket:randomUUID()})).toThrow();
  const spec = publish.spec(approval);
  expect(spec.paths).toHaveLength(3);
  expect(spec.resources).toHaveLength(2);
  expect(spec.resources.join(" ")).not.toContain(settings.vaultPath);
  expect(()=>publish.spec(approval)).toThrow();
  const pending = publish.review(request);
  publish.reset();
  await expect(pending).rejects.toThrow();
  settings.hugoProjectPath = "";
  await expect(publish.review(request)).rejects.toThrow(/站点/);
  expect(await publish.counts(request.binding)).toHaveLength(6);
  await expect(publish.example()).rejects.toThrow();
  expect(files.root).toBe(settings.vaultPath);
});

it("PUB-02 确认前后分别核实目标和来源，中途有修改不记成功",async()=>{
  const {publish,request,settings,target,dataDir,files} = await setup();
  Object.assign(target,{files:{}});
  expect((await publish.review(request)).fullReview).toBe(true);
  Object.assign(target,{head:"",tip:"",files:{}});
  const submit = async()=>{
    const plan = await publish.review(request);
    expect(plan.previous).toEqual([]);
    expect(plan.notice).toContain("站点地址");
    expect(plan.command).toBe("hugo");
    expect(plan.appearance).toBe(false);
    expect(plan.theme).toContain("Hextra hextra");
    const approval = {binding:request.binding,confirmed:true as const,ticket:plan.ticket};
    expect(()=>publish.spec({...approval,confirmed:false as true})).toThrow();
    return publish.spec(approval);
  };
  const first = await submit();
  target.identity = "changed";
  expect((await runJob("publish",first.run)).status).toBe("failed");
  expect(deliver).not.toHaveBeenCalled();
  const second = await submit();
  vi.mocked(deliver).mockImplementationOnce(async (_job,_target,_dir,_manifest,check)=>{
    settings.buildCommand+=" --minify";
    await check();
    return "bad";
  });
  expect((await runJob("publish",second.run)).status).toBe("failed");
  expect(complete).not.toHaveBeenCalled();
  settings.buildCommand = "hugo";
  const third = await submit();
  vi.mocked(deliver).mockImplementationOnce(async (_job,_target,_dir,_manifest,check)=>{
    await check();
    return "good";
  });
  const job = await runJob("publish",third.run);
  expect(job.status,job.message ?? "").toBe("success");
  expect(job.message).toContain("已推送，待核实 · good");
  expect(complete).toHaveBeenCalledWith(target);
  settings.hugoProjectPath = await realpath(dataDir);
  await expect(publish.review(request)).rejects.toThrow(/独立/);
  settings.hugoProjectPath = path.join(await realpath(dataDir),"inside");
  await expect(publish.review(request)).rejects.toThrow(/独立/);
  settings.hugoProjectPath = path.dirname(await realpath(dataDir));
  await expect(publish.review(request)).rejects.toThrow(/独立/);
  settings.hugoProjectPath = files.root;
  settings.deployRepoPath = "";
  await expect(publish.review(request)).rejects.toThrow(/设置/);
});
