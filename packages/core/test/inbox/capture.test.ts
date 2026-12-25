import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { silentLogger } from "../../src/logger.ts";
import type { DraftInput } from "../../src/contract/workspace.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { VaultSession } from "../../src/vault/session.ts";
import { createCaptures } from "../../src/library/intake/capture.ts";
import { requestKey } from "../../src/library/intake/receipts.ts";
import { captureId, originKey, receiptKey, stageReceipt } from "../../src/vault/captureRecords.ts";
import { inspectFile } from "../../src/upload/scope.ts";
import type { AssetScope } from "../../src/library/authorized.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

const opened: Core[] = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map(c => c.close()));
  await cleanupTempDirs();
});

async function start(root: string, mode: "mcp" | "test") {
  const core = await createCore({ vaultPath:root, mode, dataDir:await tempDir(), logger:silentLogger,
    github:async slug => ({ id: 77, full_name:slug, description:"图示", private:false,
      stargazers_count:5,forks_count:1,language:"Go",license:null,pushed_at:"2026-01-01T00:00:00Z" }) });
  opened.push(core);
  return core;
}

async function setup() {
  const root = await makeVault({
    "docs/公开/说明.md":"[帮助](帮助.md)\n[隐藏](../内部/隐藏.md)\n[外站](https://example.org/)",
    "docs/公开/帮助.md":"有用",
    "docs/内部/_index.md":"---\ndraft: true\n---\n",
    "docs/内部/隐藏.md":"内部材料",
  });
  const ui = await start(root,"test");
  const { binding } = await ui.workspace.list();
  const enabled = await ui.workspace.enable({ binding,confirmed:true });
  if (!enabled.sourceId) throw new Error("未启用");
  const scope: AssetScope = { sourceId:enabled.sourceId,registrationId:randomUUID(),read:[],includePrivate:false,capture:true,verify:vi.fn(async () => {}) };
  const { assets } = await start(root,"mcp");
  return { ui,scope,assets,root,binding,files:new WorkspaceFiles(root,()=>{}) };
}

const input = { requestId:"client-1",type:"article" as const,title:"排查",content:"原文",source:"notes/idea.md" };

it("MCP-03 同号并发只产生一份私有待办。重启、编辑、归档、删除均不会重放", async () => {
  const { assets,scope,ui,root,binding,files } = await setup();
  const [first,second] = await Promise.all([assets.capture(scope,input),assets.capture(scope,input)]);
  expect(first).toEqual(second);
  expect(first.status).toBe("pending");
  const id = first.draftId!;
  const { version,files:parts,inherited:_inherited,updated:_updated,...draft } = await ui.workspace.draft({ binding,id });
  expect(draft).toMatchObject({ private:true,title:input.title,body:input.content,kind:"mcp" });
  expect(parts).toEqual([]);
  const saved = await ui.workspace.save({ binding,version,draft:{ ...draft,body:"自己修改",folder:"公开" } });
  expect((await ui.workspace.list()).drafts[0]).toMatchObject({ kind:"mcp" });
  const reopened = (await start(root,"mcp")).assets;
  expect(await reopened.capture(scope,input)).toEqual(first);
  expect((await ui.workspace.draft({ binding,id })).body).toBe("自己修改");
  await expect(assets.capture(scope,{ ...input,content:"第二份" })).rejects.toMatchObject({ code:"conflict" });
  expect(await assets.status({ ...scope,registrationId:randomUUID() },input.requestId)).toEqual({ status:"unknown" });
  const result = await ui.workspace.archive({ binding,id,version:saved.version });
  expect(await assets.capture(scope,input)).toEqual({ status:"archived" });
  expect(await assets.status({ ...scope,read:["article"] },input.requestId)).toEqual({status:"archived"});
  const readable: AssetScope = { ...scope,read:["article"],includePrivate:true };
  expect(await reopened.status(readable,input.requestId)).toEqual({ status:"archived",target:{ type:"article",id } });
  expect((await verifyInventory(files)).some(name => name.startsWith(".solobase/captures/"))).toBe(true);
  const bin = await tempDir("trash");
  const deleter = await createCore({ vaultPath:root,mode:"test",dataDir:await tempDir(),logger:silentLogger,
    platform:{trash:file => fs.rename(file,path.join(bin,path.basename(file)))} });
  opened.push(deleter);
  await deleter.vault.trashDoc(result.path);
  expect(await reopened.capture(scope,{ ...input,content:"不同" })).toEqual({ status:"expired" });
  const [name] = await files.names(".solobase/captures");
  expect(JSON.parse((await files.bytes(".solobase/captures/" + name))!.toString())).toEqual({status:"expired"});
  expect((await ui.workspace.list()).drafts).toHaveLength(0);
  await verifyInventory(files);
});

it("MCP-03 有同名文章时拒绝归档，保留待办、回执和正式原文，后续可继续修改", async () => {
  const { assets,scope,ui,binding } = await setup();
  const first = await assets.capture(scope,{ ...input,title:"帮助" });
  const id = first.draftId!;
  const { version,files:_parts,inherited:_inherited,updated:_updated,...draft } = await ui.workspace.draft({binding,id});
  const saved = await ui.workspace.save({binding,version,draft:{...draft,folder:"公开"}});
  await expect(ui.workspace.archive({binding,id,version:saved.version})).rejects.toThrow(/已存在/);
  expect((await ui.vault.readDoc("公开/帮助.md")).body).toBe("有用");
  expect(await assets.status(scope,input.requestId)).toEqual(first);
  await ui.workspace.discard({binding,id,version:saved.version});
});

it("MCP-03 四类配置与说明不借路径读文件，撤权及切库先于写入，丢弃后失效", async () => {
  const { assets,scope,ui,binding,files } = await setup();
  const request = { ...input,type:"tool" as const,content:"工具说明，稍后补原件" };
  await expect(assets.capture({ ...scope,capture:false },request)).rejects.toThrow();
  await expect(assets.capture({ ...scope,sourceId:randomUUID() },request)).rejects.toThrow();
  await expect(assets.capture(scope,{ ...request,source:"C:/a/b" })).rejects.toThrow();
  const verify = vi.fn(async () => { if (verify.mock.calls.length >= 2) throw new Error("已撤权"); });
  await expect(assets.capture({ ...scope,verify },request)).rejects.toThrow(/撤权/);
  expect((await ui.workspace.list()).drafts).toEqual([]);
  const result = await assets.capture(scope,request);
  const id = result.draftId!;
  const draft = await ui.workspace.draft({ binding,id });
  expect(draft.tool?.purpose).toContain("工具说明");
  expect(draft.files).toEqual([]);
  await ui.workspace.discard({ binding,id,version:draft.version });
  expect(await assets.capture(scope,input)).toEqual({ status:"expired" });
  for (const type of ["agent","skill","workflow"] as const) {
    const incoming = await assets.capture(scope,{ ...input,requestId:type,type });
    const saved = await ui.workspace.draft({binding,id:incoming.draftId!});
    expect(saved.type).toBe(type);
    expect(JSON.stringify(saved[type])).toContain(input.content);
  }
  await verifyInventory(files);
});

it("MCP-02 过滤发生在关联和结果输出之前，投递许可不能推断私有标题或手工关系", async () => {
  const { ui,binding,scope,assets } = await setup();
  const all = await ui.library.list({binding});
  const a = all.find(item => item.path === "公开/说明.md")!;
  const b = all.find(item => item.path === "公开/帮助.md")!;
  const ref = { type:a.type,id:a.id };
  await ui.library.link({ binding,ref,target:{ type:b.type,id:b.id },reason:"私人说明" });
  await expect(assets.search(scope,"")).rejects.toThrow();
  const read:AssetScope = { ...scope,read:["article"] };
  const hits = await assets.search(read,"");
  expect(hits).toHaveLength(2);
  expect(JSON.stringify(hits)).not.toContain("隐藏");
  const content = (await assets.read(read,ref)).content;
  expect(content).toContain("帮助");
  expect(content).toContain("https://example.org/");
  expect(content).not.toContain("隐藏");
  expect((await assets.relations(read,ref,"outgoing"))).toHaveLength(1);
  expect((await assets.relations(read,{type:b.type,id:b.id},"incoming"))).toHaveLength(1);
  await expect(assets.search(read,"","agent")).rejects.toThrow();
  expect(JSON.stringify(await assets.relations(read,ref))).not.toContain("私人说明");
  await expect(assets.read(read,{type:"article",id:"path:内部/隐藏.md"})).rejects.toThrow();
  expect(await assets.search({ ...read,includePrivate:true },"内部材料")).toHaveLength(1);
});

it("MCP-02 标题、路径、摘要和正文均不能透出疑似凭据", async () => {
  const { scope,assets,files } = await setup();
  const read:AssetScope = { ...scope, read:["article"] };
  await files.create("docs/公开/token=sample9876.md","安全内容");
  await files.create("docs/公开/密钥.md","token=sample9876");
  const results = await assets.search(read,"");
  expect(JSON.stringify(results)).not.toMatch(/sample9876|安全内容/);
  await expect(assets.read(read,{ type:"article",id:"path:公开/密钥.md" })).rejects.toThrow();
});

it("MCP-01 源仓只接收本资料源切换标记，拒绝混入其他来源和本机登记", async () => {
  const {scope,files} = await setup();
  const file = ".solobase/mcp.json";
  const mark = {version:1,sourceId:scope.sourceId};
  await files.create(file,JSON.stringify(mark));
  expect(await verifyInventory(files)).toContain(file);
  await files.replace(file,{...mark,sourceId:randomUUID()});
  await expect(verifyInventory(files)).rejects.toThrow(/资料源/);
  await files.replace(file,{...mark,clients:[]});
  await expect(verifyInventory(files)).rejects.toThrow();
});

it("MCP-03 换机取回回执须重验登记，首份写入中断一起回退，损坏不覆盖", async () => {
  const { scope,assets,ui,root,files } = await setup();
  await expect(assets.status(scope," ")).rejects.toThrow(/编号/);
  await expect(assets.capture(scope,{ ...input,content:"token=aaaaaaaaaa" })).rejects.toThrow(/凭据/);
  const create = WorkspaceFiles.prototype.create;
  const spy = vi.spyOn(WorkspaceFiles.prototype,"create").mockImplementation(async function (this: WorkspaceFiles,key,bytes) {
    if (key.startsWith(".solobase/captures")) throw new Error("写入失败");
    return create.call(this,key,bytes);
  });
  try {
    await expect(assets.capture(scope,input)).rejects.toThrow(/回退/);
  } finally { spy.mockRestore(); }
  expect((await ui.workspace.list()).drafts).toHaveLength(0);
  expect(await assets.status(scope,input.requestId)).toEqual({status:"unknown"});
  const first = await assets.capture(scope,input);
  const copy = await tempDir("second");
  await fs.cp(root,copy,{recursive:true});
  const remote = (await start(copy,"mcp")).assets;
  await expect(remote.status({ ...scope,capture:false },input.requestId)).rejects.toThrow();
  expect(await remote.capture(scope,input)).toEqual(first);
  const file = receiptKey(requestKey(scope.sourceId,"mcp",scope.registrationId,input.requestId));
  const record = JSON.parse((await files.bytes(file))!.toString());
  expect(Object.keys(record).sort()).toEqual(["digest","id","status","type"]);
  for (const patch of [{type:"skill"},{status:"archived"},{id:randomUUID()}]) {
    await files.replace(file,{ ...record,...patch });
    await expect(assets.status(scope,input.requestId)).rejects.toMatchObject({code:"conflict"});
  }
  await files.create(".solobase/captures/broken.json","{}");
  await expect(verifyInventory(files)).rejects.toThrow(/回执/);
});

it("MCP-03 已存在的出处不可被投递接管，异常清理不留恢复屏障，失效回执不可复活", async () => {
  const {scope,assets,files,ui} = await setup();
  const key = requestKey(scope.sourceId,"mcp",scope.registrationId,input.requestId);
  const id = captureId(key);
  await files.create(originKey(id),"[]");
  await expect(assets.capture(scope,input)).rejects.toThrow(/已存在/);
  expect((await ui.workspace.list()).drafts).toEqual([]);
  expect((await files.bytes(originKey(id)))?.toString()).toBe("[]");
  await files.create(receiptKey(key),JSON.stringify({status:"expired"}));
  await expect(stageReceipt(files,id,"archived",new Map(),new Map())).rejects.toThrow(/失效/);
});

it("MCP-02 六库读取只给允许的说明，执行者另验范围，过滤个人备注、指令和原件", async () => {
  const { ui,binding,scope,assets } = await setup();
  const { workspace,library } = ui;
  const read: AssetScope = { ...scope,read:["agent","workflow","bookmark","skill","tool"], includePrivate:true };
  const base = { title:"核对",folder:"交付",private:true,body:"",
    skill:{ scenario:"核对交付",inputs:"",result:"",steps:["确认"],example:"" } };
  async function save(input: Partial<DraftInput> & Pick<DraftInput,"type">) {
    const draft = { ...base,id:randomUUID(),...input };
    const { id,version } = await workspace.save({binding,draft});
    await workspace.archive({binding,id,version});
    return {id,type:input.type};
  }
  const skill = await save({type:"skill"});
  const tool = await save({type:"tool",tool:{kind:"url",url:"https://example.org/",platform:"",version:"",purpose:"图示",usage:"",output:""}});
  const agent = await save({type:"agent",agent:{role:"复核",example:"样例",permissions:["read"],instructions:"个人指令",dependencies:[skill]}});
  const workflow = await save({type:"workflow",workflow:{goal:"验收",input:"说明",steps:[{executor:agent,action:"审阅",output:"结果"}]}});
  const mark = await library.bookmark({binding,url:"https://github.com/example/demo",note:"个人备注"});
  const limited: AssetScope = { ...read,read:["workflow"] };
  expect(await assets.relations(limited,workflow)).toEqual([]);
  expect(JSON.stringify(await assets.read(limited,workflow))).not.toContain(agent.id);
  expect(JSON.stringify(await assets.read(read,workflow))).toContain(agent.id);
  expect(await assets.relations(read,agent,"outgoing")).toHaveLength(1);
  expect(await assets.search(read,"核对","skill")).toHaveLength(1);
  for (const ref of [agent,workflow,tool,skill,{type:"bookmark" as const,id:mark.id}]) {
    const value = await assets.read(read,ref);
    expect(value.content).toBeTruthy();
    expect(JSON.stringify(value)).not.toMatch(/个人备注|个人指令|permissions|SKILL.md|files/);
    await expect(assets.read({ ...read,includePrivate:false },ref)).rejects.toThrow();
  }
});

it("PROJ-03 存入已核实的工具原件，只保留认可的相对出处，批量重试不重写", async () => {
  const { ui,binding,root,files } = await setup();
  const session = new VaultSession(silentLogger,false,()=>{});
  const captures = createCaptures(session, async () => root);
  const key = session.current();
  const request = { projectId:randomUUID(),requestId:"preview:1",draft:{
    id:randomUUID(),type:"tool" as const,title:"检查",private:false,folder:"",body:"",
    skill:{scenario:"",inputs:"",result:"",steps:[],example:""},
    tool:{kind:"file" as const,purpose:"校验",url:"",platform:"Windows",version:"1",usage:"本机使用",output:"结果"} },
    origin:[{ path:"scripts/check.ps1",version:"a1" }],
    attachment:{path:"check.ps1",purpose:"校验",bytes:Buffer.from("hello")} };
  await expect(captures.store(key,{ ...request,origin:[{path:"../x",version:"abc"}] })).rejects.toThrow();
  await expect(captures.store(key,{ ...request,attachment:{ ...request.attachment,path:"tool.yaml" } })).rejects.toThrow();
  await expect(captures.store(key,{ ...request,draft:{ ...request.draft,type:"article" } })).rejects.toThrow();
  const result = await captures.store(key,request);
  const id = result.draftId!;
  const saved = await ui.workspace.draft({ binding,id });
  expect(saved).toMatchObject({ kind:"project" });
  expect((await ui.workspace.list()).drafts[0]).toMatchObject({ kind:"project" });
  expect(saved.private).toBe(true);
  expect(saved.files[0].size).toBe(5);
  const again = await captures.store(key,{...request,draft:{...request.draft,id:randomUUID()}});
  expect(again).toEqual(result);
  await ui.workspace.archive({ binding,id,version:saved.version });
  const status = () => captures.status(key,request.projectId,request.requestId);
  expect(await status()).toEqual({status:"archived",target:{type:"tool",id}});
  const entries = await verifyInventory(files);
  expect(entries).toContain(".solobase/origins/" + id + ".json");
  const issues = { credentials: [] as string[], sensitive: [] as string[] };
  await inspectFile(root,originKey(id),"local","sha1",issues);
  expect(issues.sensitive).toContain(originKey(id));
  const detail = await ui.library.detail({binding,ref:{type:"tool",id}});
  const {token} = await ui.library.impact({binding,ref:{type:"tool",id},version:detail.version});
  await ui.library.remove({binding,token,confirmed:true});
  expect(await status()).toEqual({status:"expired"});
  expect(await files.names(".solobase/origins")).toEqual([]);
  await verifyInventory(files);
});
