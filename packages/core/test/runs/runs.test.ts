import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runInputs } from "../../src/contract/runs.ts";
import { defaultSettings } from "../../src/contract/settings.ts";
import type { ResourceDetail } from "../../src/contract/library.ts";
import type { ResourceRef } from "../../src/contract/resources.ts";
import { AppError } from "../../src/contract/errors.ts";
import { createRuns, type RunDependencies } from "../../src/runs/service.ts";
import { createStepJobs } from "../../src/jobs/steps.ts";

const binding = randomUUID();
const doc = { type: "article", id: "reading.md" } as const;
const ref = <T extends ResourceRef["type"]>(type:T) => ({ type, id: randomUUID() });
const flow = ref("workflow");
const agent = ref("agent");
const skill = ref("skill");
const tool = ref("tool");
const url = "https://example.org/draw";
const at = (ref:ResourceRef) => ({ binding, ref });
const prepare = (ref: ResourceRef) => ({ ...at(ref), version:"v1", input:"材料", references:[] });
const action = ({token}:{token:string}) => ({ binding, token });
const step = (view:{token:string;index:number}, input="材料") => ({
  ...action(view), step:view.index, confirmed:true as const, input,
});

function detail(ref: typeof flow | typeof agent | typeof skill | typeof tool):ResourceDetail {
  const draft = {
    ...ref, title:ref.type, folder:"", private:true, body:"",
    skill:{ scenario:"", inputs:"文章", steps:["提取要点"], example:"", result:"要点" },
    agent:{role:"整理员", instructions:"合并要点", permissions:["read" as const],dependencies:[skill],example:""},
    workflow:{goal:"写作",input:"资料",steps:[
      { executor:tool,action:"打开",output:"已打开" },
      { executor:null,action:"核对图",output:"核对结果" },
      { executor:agent,action:"整理",output:"文稿" },
    ]},
    tool:{kind:"url" as const,url,purpose:"绘图",platform:"",version:"",usage:"",output:"图"},
  };
  return {
    ...ref, draft, files:[], dependencies:ref===agent?[skill]:ref===flow?[tool,agent]:[],
    title:ref.type, description:"简介", folder:"", path:ref.type, private:true,
    inherited:false, version:"v1", fileNames:[], missing:[],
  };
}
let dataDir:string;
let deps:RunDependencies;
let runs:ReturnType<typeof createRuns>;
let article:{title:string;body:string;version:string};
let items:Map<string, ResourceDetail>;
const model = vi.fn<NonNullable<RunDependencies["model"]>>();
const append = vi.fn<RunDependencies["append"]>();
const open = vi.fn<RunDependencies["open"]>();
const receipts = async () => readdir(path.join(dataDir,"runs"));
beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(),"sololog-runs-"));
  article = {title:"文章",version:"a1",body:"只传选中的材料"};
  items = new Map([flow,agent,skill,tool].map(r=>[r.id,detail(r)]));
  deps = {
    dataDir, settings:defaultSettings, jobs:createStepJobs(), binding:()=>binding, source:async()=>"source",
    detail:async({ref})=>structuredClone(items.get(ref.id)!),
    article:async()=>({...article}), save:vi.fn(), append:append.mockReset(),
    model:model.mockReset().mockResolvedValue("结果"),open:open.mockReset(),
    reveal:vi.fn(),emit:vi.fn(),
  };
  runs=createRuns(deps);
});
afterEach(async () => { await rm(dataDir,{recursive:true,force:true}); });

it("RUN-01 只接受明确确认和稳定引用，不接受命令、隐含授权或路径跳转", async () => {
  const args = step({token:randomUUID(),index:0});
  const schema = runInputs["runs.step"];
  expect(schema.parse(args)).toEqual(args);
  for (const extra of [{command:"run"},{confirmed:false},{step:-1},{step:1.5}])
    expect(schema.safeParse({...args,...extra}).success).toBe(false);
  expect(runInputs["runs.prepare"].safeParse({...prepare(agent),references:[{...doc,body:"越权"}]}).success).toBe(false);
  await expect(runs.prepare(prepare(doc))).rejects.toThrow();
  await expect(runs.prepare({...prepare(skill),binding:randomUUID()})).rejects.toThrow();
});

it("RUN-06 逐步交接、重启、定位失败并重试，不重放已打开的网址", async()=>{
  const first = await runs.prepare(prepare(flow));
  expect(first.state).toBe("ready");
  expect(first.dependencies.map(d=>d.type).sort()).toEqual(["agent","skill","tool"]);
  expect(first.steps[0]?.url).toBe(url);
  expect(open).not.toHaveBeenCalled();
  const next = await runs.step(step(first));
  expect(next.index).toBe(1);
  expect(next.steps[0].output).toBe("已打开 " + url);
  expect(open).toHaveBeenCalledWith(url);
  await expect(runs.step(step(first))).rejects.toThrow();
  runs.reset();
  runs=createRuns(deps);
  await expect(runs.prepare(prepare(flow))).rejects.toThrow();
  const back = (await runs.pending(at(flow)))!;
  expect(back.index).toBe(1);
  expect(back.token).not.toBe(first.token);
  const edit = await runs.step(step(back,"人工核对"));
  expect(edit.steps[1]?.output).toBe("人工核对");
  expect(edit.steps[1]?.input).toBe(next.steps[0].output);
  expect(model).not.toHaveBeenCalled();
  model.mockRejectedValueOnce(new AppError("ai_error","暂不可用"));
  const failed = await runs.step(step(edit,"修订稿"));
  expect(failed).toMatchObject({state:"failed",index:2});
  expect(failed.error).toContain("暂不可用");
  const done = await runs.step(step(failed,"再修订"));
  expect(done).toMatchObject({state:"done",result:"结果",index:3});
  expect(done.steps[2]?.input).toBe("再修订");
  expect(model.mock.calls[1]?.[0].prompt).toContain("再修订");
  expect(model.mock.calls[1]?.[0].prompt).toContain("合并要点");
  expect(model.mock.calls[1]?.[0].prompt).toContain("提取要点");
  expect(model.mock.calls[1]?.[0].prompt).not.toContain(article.body);
  expect(open).toHaveBeenCalledTimes(1);
  expect(deps.emit).toHaveBeenCalledWith({token:edit.token,index:2,message:"正在执行第 3 步"});
  expect(await receipts()).toEqual([]);
});

it("RUN-03 网址状态不明先核实，确认已生效时不重放，未生效才允许重试", async()=>{
  open.mockRejectedValue(new Error("unknown"));
  const preview = await runs.prepare({...prepare(tool),input:""});
  const uncertain = await runs.step(step(preview,""));
  expect(uncertain).toMatchObject({state:"unknown",unknown:"step"});
  await expect(runs.step(step(uncertain))).rejects.toThrow();
  runs=createRuns(deps);
  const view = (await runs.pending(at(tool)))!;
  const verify = {...action(view),confirmed:true as const,step:0,applied:false,output:""};
  const retry=await runs.resolve(verify);
  expect(retry.state).toBe("ready");
  await runs.step(step(retry));
  await expect(runs.resolve({...verify,applied:true})).rejects.toThrow();
  const done=await runs.resolve({...verify,applied:true,output:"确认已打开"});
  expect(done.result).toBe("确认已打开");
  expect(open).toHaveBeenCalledTimes(2);
  expect(await receipts()).toEqual([]);
});

it("RUN-04 Skill 按步骤只读取所选材料，复核输入、引用版本及外部执行条件", async()=>{
  const missing = await runs.prepare({...prepare(skill),input:" "});
  expect(missing.blocked.join()).toContain("输入");
  await expect(runs.step(step(missing))).rejects.toThrow();
  const args = {...prepare(skill),references:[doc]};
  const view = await runs.prepare(args);
  article.version="a2";
  await expect(runs.step(step(view))).rejects.toThrow(/预览/);
  const fresh=await runs.prepare(args);
  expect(fresh.references[0]).toEqual({...doc,title:"文章",version:"a2"});
  const done=await runs.step(step(fresh));
  expect(model).toHaveBeenCalledTimes(1);
  const prompt = model.mock.calls[0]![0].prompt;
  for (const text of ["提取要点",article.body,"材料","文章"]) expect(prompt).toContain(text);
  const saved=await runs.save(action(done));
  expect(deps.save).toHaveBeenCalledWith(binding,saved.id,expect.any(String),expect.stringMatching(/skill/));
  const body = vi.mocked(deps.save).mock.calls[0]![3];
  expect(body).toBe("结果\n\n来源：skill · v1\n1. 提取要点（skill · v1）");
  expect(vi.mocked(deps.save).mock.calls[0]![2]).toBe("skill · 运行结果");
  expect(body).not.toContain(article.body);
  await expect(runs.review({...action(done),ref:doc})).rejects.toThrow();
  await expect(runs.save(action(done))).rejects.toThrow();
  expect(deps.save).toHaveBeenCalledTimes(1);
});

it("RUN-05 Agent 只给本人核对的目标追加，冲突保留结果，支持另存私有待办",async()=>{
  const view=await runs.prepare(prepare(agent));
  const done=await runs.step(step(view));
  const target={...action(done),ref:doc};
  await expect(runs.review({...target,ref:skill})).rejects.toThrow();
  const plan=await runs.review(target);
  expect(plan.target).toMatchObject({...doc,version:"a1"});
  expect(plan.text).toBe("结果");
  const approve={...action(done),ticket:plan.ticket,confirmed:true as const};
  article.version="a2";
  await expect(runs.append(approve)).rejects.toThrow();
  expect(append).not.toHaveBeenCalled();
  const again=await runs.review(target);
  await expect(runs.append(approve)).rejects.toThrow();
  await runs.append({...approve,ticket:again.ticket});
  expect(append).toHaveBeenCalledWith(binding,doc,"a2","结果");
  await expect(runs.review(target)).rejects.toThrow();
  await runs.save(action(done));
  expect(await receipts()).toEqual([]);
});

it("RUN-02 外部提交状态未知时保存最小回执，确认后不二次追加",async()=>{
  const done=await runs.step(step(await runs.prepare(prepare(agent))));
  const review=await runs.review({...action(done),ref:doc});
  append.mockRejectedValueOnce(new AppError("internal","中断"));
  await expect(runs.append({...action(done),ticket:review.ticket,confirmed:true})).rejects.toThrow();
  runs=createRuns(deps);
  const pending=(await runs.pending(at(agent)))!;
  expect(pending).toMatchObject({state:"unknown",unknown:"append",result:"结果"});
  expect(pending.unknownTarget).toEqual({...doc,title:"文章",version:"a1"});
  const settled=await runs.resolve({...action(pending),confirmed:true,step:1,applied:true,output:""});
  expect(settled.appended).toBe(true);
  expect(settled.unknownTarget).toBeUndefined();
  expect(await receipts()).toEqual([]);
  expect(append).toHaveBeenCalledTimes(1);
});

it("RUN-03 文件工具只定位已核对的原件，版本变化后拒绝继续", async()=>{
  const item=items.get(tool.id)!;
  item.draft!.tool={...item.draft!.tool!,kind:"file",url:"",platform:"Windows",version:"1.0",usage:"--help"};
  item.files=["tool.yaml","a.exe","b.py","c.zip","d.msi"].map(path=>({path,digest:"11".repeat(32),size:7,purpose:"本体"}));
  const view=await runs.prepare(prepare(tool));
  expect(view.blocked.length).toBeGreaterThan(0);
  expect(view.files[0]).toMatchObject({platform:"Windows",version:"1.0",parameters:"--help"});
  expect(view.files[1]?.interpreter).toMatch(/python/i);
  expect(view.files[2]?.conflict).toBeTruthy();
  expect(view.files[2]?.target).toBeTruthy();
  expect(view.files[3]?.kind).toBe("安装包");
  await expect(runs.step(step(view))).rejects.toThrow();
  await expect(runs.reveal({...action(view),path:"../a.exe"})).rejects.toThrow();
  await runs.reveal({...action(view),path:"a.exe"});
  expect(deps.reveal).toHaveBeenCalledWith(binding,tool,"v1","a.exe");
  item.version="v2";
  await expect(runs.reveal({...action(view),path:"a.exe"})).rejects.toThrow();
  expect(deps.reveal).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

it("RUN-01 不执行越权操作、缺失依赖与非网页目标；每一步复核执行者", async()=>{
  const item=items.get(agent.id)!;
  item.draft!.agent!.permissions=["execute"];
  expect((await runs.prepare({...prepare(agent),references:[doc]})).blocked.length).toBeGreaterThan(0);
  expect((await runs.prepare(prepare(agent))).blocked.join()).toContain("读取");
  item.draft!.agent!.permissions=["read"];
  item.missing=["技能已删除"];
  expect((await runs.prepare(prepare(flow))).blocked.join()).toContain("技能已删除");
  item.missing=[];
  const view=await runs.prepare(prepare(flow));
  item.version="v2";
  await expect(runs.step(step(view))).rejects.toThrow();
  for (const url of ["file:///bad","javascript:bad","https://u:p@example.org/","invalid","https://example.org/?token=1234567"]) {
    items.get(tool.id)!.draft!.tool!.url=url;
    const invalid=await runs.prepare(prepare(tool));
    expect(invalid.blocked.join()).toContain("第 1 步");
    expect(invalid.steps[0].url).toBeUndefined();
  }
  expect(open).not.toHaveBeenCalled();
});

it("RUN-01 步骤明确标出阻断位置，允许只读角色，权限不传递", async()=>{
  const role=items.get(agent.id)!;
  delete deps.model;
  const noModel=await runs.prepare(prepare(flow));
  expect(noModel.blocked.join()).toContain("第 3 步：缺少可用的 AI 客户端");
  deps.model=model;
  items.delete(skill.id);
  deps.detail=async ({ref})=>{
    if(!items.has(ref.id)) throw new Error("不存在");
    return structuredClone(items.get(ref.id)!);
  };
  expect((await runs.prepare(prepare(flow))).blocked.join()).toContain("第 3 步：缺少或无法核对 skill:" + skill.id);
  role.dependencies=[];
  role.draft!.agent!.dependencies=[];
  role.draft!.agent!.permissions=[];
  const plain=await runs.prepare(prepare(agent));
  expect(plain.blocked).toEqual([]);
  expect(plain.effects.join()).toContain("第 1 步：交给 claude");
  await expect(runs.save(action(plain))).rejects.toThrow();
  await expect(runs.review({...action(plain),ref:doc})).rejects.toThrow();
  await expect(runs.step(step(plain," "))).rejects.toThrow();
  await expect(runs.step(step(plain,"临时替换首步材料"))).rejects.toThrow(/预览/);
  await expect(runs.step(step(plain,"token=secretsecret"))).rejects.toThrow();
  const done=await runs.step(step(plain));
  await expect(runs.step(step(done))).rejects.toThrow();
  expect(model.mock.calls[0]![0].prompt).not.toContain("提取要点");
});

it("RUN-04 未授权的正文、凭据或本机路径不会进入提示词与回执",async()=>{
  const frame=await runs.prepare({...prepare(flow),references:[doc,skill,agent,flow,tool]});
  expect(frame.effects).toContain("第 1 步：系统浏览器打开 "+url+"，不发送交接内容");
  const second=await runs.step(step(frame));
  const file=path.join(dataDir,"runs",(await receipts())[0]);
  const raw=await readFile(file,"utf8");
  expect(raw).not.toContain(article.body);
  expect(raw).not.toContain("合并要点");
  const third=await runs.step(step(second,"已确认"));
  const done=await runs.step(step(third));
  expect(done.result).toBe("结果");
  const prompt=model.mock.calls[0]![0].prompt;
  for(const text of [article.body,"提取要点","合并要点","写作","绘图"]) expect(prompt).toContain(text);
  expect(prompt).not.toContain(doc.id);
  article.body="password=123456789";
  expect((await runs.prepare({...prepare(skill),references:[doc]})).blocked.join()).toContain("凭据");
  items.get(skill.id)!.draft!.skill.example=article.body;
  expect((await runs.prepare(prepare(skill))).blocked.join()).toContain("第 1 步：材料可能包含凭据");
});

it("RUN-02 待办状态未知不重放，恢复用最后一步结果；目标冲突保留可调整结果",async()=>{
  const p=await runs.prepare(prepare(flow));
  const a=await runs.step(step(p));
  const b=await runs.step(step(a,"人工"));
  const done=await runs.step(step(b,"手工修改"));
  expect(done.steps[1].input).toBe("已打开 "+url);
  vi.mocked(deps.save).mockRejectedValueOnce(new Error("broken"));
  await expect(runs.save(action(done))).rejects.toThrow();
  const id=vi.mocked(deps.save).mock.calls[0]![1];
  runs=createRuns(deps);
  const state=(await runs.pending(at(flow)))!;
  expect(state).toMatchObject({unknown:"save",result:"结果"});
  expect(state.error).toContain("workflow · 运行结果");
  await expect(runs.cancel(action(state))).rejects.toThrow();
  const settled=await runs.resolve({...action(state),confirmed:true,step:3,applied:true,output:""});
  expect(settled).toMatchObject({state:"done",saved:id});
  expect(settled.appended).toBeUndefined();
  await expect(runs.save(action(settled))).rejects.toThrow();
  expect(await receipts()).toEqual([]);
  const agentDone=await runs.step(step(await runs.prepare(prepare(agent))));
  const review=await runs.review({...action(agentDone),ref:doc});
  append.mockRejectedValueOnce(new AppError("conflict","文章已变更"));
  await expect(runs.append({...action(agentDone),ticket:review.ticket,confirmed:true})).rejects.toThrow("文章已变更");
  expect(await runs.pending(at(agent))).toMatchObject({state:"done",result:"结果"});
  expect(await receipts()).toEqual([]);
});

it("RUN-06 回执损坏不猜测重放；无绑定或换源后不得沿用原预览", async()=>{
  const f=await runs.prepare(prepare(flow));
  await runs.step(step(f));
  await writeFile(path.join(dataDir,"runs",(await receipts())[0]),"{");
  runs=createRuns(deps);
  await expect(runs.pending(at(flow))).rejects.toThrow(/回执/);
  const t=await runs.prepare(prepare(tool));
  deps.source=async()=>"other";
  await expect(runs.step(step(t))).rejects.toThrow();
  deps.source=async()=>"";
  await expect(runs.prepare(prepare(tool))).rejects.toThrow();
  deps.binding=randomUUID;
  await expect(runs.cancel(action(t))).rejects.toThrow();
});

it("RUN-06 交接为空时阻断，第一步人工不走模型，客户端异常可重试", async()=>{
  const workflow=items.get(flow.id)!.draft!.workflow!;
  workflow.steps.shift();
  const preview=await runs.prepare(prepare(flow));
  expect(preview.steps[0].executor).toBeNull();
  expect(preview.effects).toHaveLength(1);
  const confirmed=await runs.step(step(preview,"首步手工结果"));
  expect(confirmed.steps[0]).toMatchObject({input:"材料",output:"首步手工结果"});
  expect(model).not.toHaveBeenCalled();
  await expect(runs.step(step(confirmed,""))).rejects.toThrow(/输入/);
  model.mockResolvedValueOnce(" ").mockRejectedValueOnce(new Error("含本地路径的系统错误"));
  expect((await runs.step(step(confirmed))).error).toContain("没有返回内容");
  expect((await runs.step(step(confirmed))).error).not.toContain("系统错误");
  expect((await runs.step(step(confirmed))).state).toBe("done");
});

it("RUN-01 资料绑定在预览、读取回执或复核期间失效时停止", async()=>{
  const p=await runs.prepare(prepare(agent));
  const changed=()=>randomUUID();
  const viewed=()=>binding;
  deps.binding=vi.fn().mockReturnValueOnce(binding).mockReturnValueOnce(binding).mockImplementation(changed);
  await expect(runs.pending(at(agent))).rejects.toThrow(/预览/);
  deps.binding=vi.fn().mockReturnValueOnce(binding).mockImplementation(changed);
  await expect(runs.prepare(prepare(agent))).rejects.toThrow(/预览/);
  deps.binding=viewed;
  const read=deps.detail;
  deps.detail=async (input,client)=>{
    deps.binding=changed;
    return read(input,client);
  };
  await expect(runs.prepare(prepare(skill))).rejects.toThrow(/预览/);
  deps.binding=viewed;
  await expect(runs.step(step(p))).rejects.toThrow(/预览/);
  expect(model).not.toHaveBeenCalled();
  deps.binding=viewed;
  await expect(runs.cancel({...action(p),binding:randomUUID()})).rejects.toThrow(/预览/);
  await expect(runs.cancel({binding,token:randomUUID()})).rejects.toThrow(/预览/);
  await expect(runs.resolve({...action(p),confirmed:true,applied:false,step:0,output:""})).rejects.toThrow();
  await expect(runs.append({...action(p),confirmed:true,ticket:randomUUID()})).rejects.toThrow();
});

it("RUN-01 关闭预览、并行重复提交、取消模型请求均不越权", async()=>{
  const preview=await runs.prepare(prepare(skill));
  await runs.cancel(action(preview));
  expect(await runs.pending(at(skill))).toBeNull();
  await expect(runs.step(step(preview))).rejects.toThrow();
  const view=await runs.prepare(prepare(skill));
  let start!: () => void;
  const started=new Promise<void>(resolve => { start = resolve; });
  model.mockImplementationOnce(({signal})=>new Promise((_,reject)=>{
    start();
    signal.addEventListener("abort",()=>reject(new Error("取消")));
  }));
  const running=expect(runs.step(step(view))).rejects.toThrow(/取消/);
  await started;
  await expect(runs.step(step(view))).rejects.toThrow();
  await runs.cancel(action(view));
  await running;
  expect(await runs.pending(at(skill))).toBeNull();
  expect(model).toHaveBeenCalledTimes(1);
});

it("RUN-01 写入回执失败时不执行外部操作，允许取消或重新预览", async()=>{
  const page=await runs.prepare(prepare(tool));
  const agentDone=await runs.step(step(await runs.prepare(prepare(agent))));
  await writeFile(path.join(dataDir,"runs"),"不能写回执");
  await expect(runs.step(step(page))).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  await expect(runs.save(action(agentDone))).rejects.toThrow();
  expect(deps.save).not.toHaveBeenCalled();
  await rm(path.join(dataDir,"runs"));
  expect((await runs.pending(at(tool)))?.unknown).toBeUndefined();
  expect((await runs.pending(at(agent)))?.unknown).toBeUndefined();
  await runs.cancel(action(page));
  await runs.cancel(action(agentDone));
});

it("RUN-06 重复的执行者只列一次，回执地址与正式步骤不符时不能再打开", async()=>{
  const sequence=items.get(flow.id)!.draft!.workflow!.steps;
  sequence.push({...sequence[0]});
  expect((await runs.prepare({...prepare(flow),input:"token=needstoremove"})).blocked.join()).toContain("凭据");
  const first=await runs.prepare(prepare(flow));
  expect(first.dependencies.filter(item=>item.type==="tool")).toHaveLength(1);
  const second=await runs.step(step(first));
  const third=await runs.step(step(second,"已确认"));
  await runs.step(step(third,"交接"));
  runs.reset();
  const file=path.join(dataDir,"runs",(await receipts())[0]);
  const snapshot=JSON.parse(await readFile(file,"utf8"));
  snapshot.view.steps[3].url="https://example.org/changed";
  await writeFile(file,JSON.stringify(snapshot));
  const last=(await runs.pending(at(flow)))!;
  await expect(runs.step(step(last))).rejects.toThrow(/预览/);
  expect(open).toHaveBeenCalledTimes(1);
});

it("RUN-01 解绑中止在途模型请求，迟到的结果不能留在新会话", async()=>{
  const first=await runs.prepare(prepare(skill));
  model.mockImplementationOnce(async ({signal})=>{
    runs.reset();
    expect(signal.aborted).toBe(true);
    return "迟到的结果";
  });
  await expect(runs.step(step(first))).rejects.toThrow(/取消/);
  expect(await runs.pending(at(skill))).toBeNull();
  expect(deps.save).not.toHaveBeenCalled();
});
