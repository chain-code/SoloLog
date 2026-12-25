import { projectRegistry } from "../../src/settings/projects.ts";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { parse } from "yaml";
import type { AiTool } from "../../src/contract/ai.ts";
import type { InstallProbe } from "../../src/contract/install.ts";
import type { AgentFields, ResourceRef } from "../../src/contract/resources.ts";
import { settingsSchema } from "../../src/contract/settings.ts";
import type { DraftInput } from "../../src/contract/workspace.ts";
import { type WorkspaceAccess } from "../../src/vault/access.ts";
import { createWorkspace } from "../../src/library/application/collection.ts";
import { installationAccess } from "../../src/library/installation.ts";
import { createInstall } from "../../src/install/service.ts";
import { createProjects } from "../../src/projects/service.ts";
import { initFormat } from "../../src/vault/format.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";

let root: string;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(),"install-service-")); });
afterEach(() => rm(root,{recursive:true,force:true}));

const skill = { scenario:"日志排查", inputs:"路径", steps:["核对记录"], result:"发生时间", example:"" };
const agent: AgentFields = { role:"复核日志",instructions:'仅核对\\路径\n提示 "不要编辑"',permissions:["read"],dependencies:[],example:"" };
const workflow = { goal:"分析",input:"日志",steps:[{ executor:null,action:"核实",output:"结论" }] };
const attachment = { path:"bin/run.txt",purpose:"资料",base64:"YWJj" };
const enabled = { version:"test-1",skill:true,readOnlyAgent:true };

async function fixture(check:()=>void = ()=>{}) {
  const repo = path.join(root,"repo");
  const vault = path.join(root,"vault");
  const dataDir = path.join(root,"data");
  await Promise.all([repo,vault,dataDir].map(name => mkdir(name)));
  await writeFile(path.join(repo,"main.ts"),"原代码");
  const sourceId = await initFormat(vault,()=>{});
  const binding = randomUUID();
  const current = {binding:String(binding)};
  const files = new WorkspaceFiles(vault,check);
  const access: WorkspaceAccess = async (_scope,action) => action(files,path.join(dataDir,"archive.json"));
  const settings = settingsSchema.parse({ vaultPath:vault });
  const projects = createProjects({ registry: projectRegistry(dataDir, () => settings, async () => vault), settings: () => settings,binding:()=>current.binding,
    aiStatus:vi.fn(),captures:{store:vi.fn(),status:vi.fn()},emit:vi.fn()});
  const register = async (name="goldenmatrix") => projects.bind({ticket:(await projects.select(repo)).ticket,name});
  const {id:projectId} = await register();
  const workspace = createWorkspace(access,()=>current.binding,()=>{});
  const probe = vi.fn<InstallProbe>().mockResolvedValue(enabled);
  const options = {dataDir,projects,access:installationAccess(access),binding:()=>current.binding,probe};
  const service = createInstall(options);
  const scope = {binding,projectId};
  async function archive<T extends "skill"|"agent"|"workflow"|"tool">(type:T, fields:Partial<DraftInput> = {}) {
    const id = randomUUID();
    const draft = {id,type,title:"排查"+type,private:true,folder:"",body:"",skill,...fields};
    const saved = await workspace.save({binding,draft,attachment:type==="skill"||type==="tool"?attachment:undefined});
    await workspace.archive({binding,id,version:saved.version});
    return {type,id};
  }
  type Selection = {type:"skill"|"agent"|"workflow";id:string};
  const plan = (ref:Selection,client:AiTool="codex") => service.plan({...scope,ref,client});
  const confirm = (ticket:string) => service.confirm({ticket,confirmed:true});
  return { sourceId,repo,vault,scope,plan,confirm,archive,service,projects,settings,probe,register,options,current,
    records:path.join(dataDir,"install.json"),list:()=>createInstall(options).list(scope) };
}

it("PROJ-04～06 核准清单后新增整包，重启核实，重复不覆盖，独立标明来源和文件变化", async () => {
  const {repo,vault,sourceId,service,archive,confirm,list,plan} = await fixture();
  const ref = await archive("skill",{title:"可能/含符号"});
  const preview = await plan(ref);
  expect(preview).toMatchObject({project:"goldenmatrix",clientVersion:"Codex test-1 · Claude Code test-1",mode:"files",already:false,blocked:[],dependencies:[]});
  expect(preview.paths[0]).toMatch(/^\.agents\/skills\/[a-z0-9-]+\/SKILL\.md$/);
  const name = preview.paths[0].split("/")[2];
  expect(preview.paths).toEqual([`.agents/skills/${name}/SKILL.md`,`.agents/skills/${name}/bin/run.txt`,`.claude/skills/${name}/SKILL.md`,`.claude/skills/${name}/bin/run.txt`]);
  expect(await readdir(repo)).toEqual(["main.ts"]);
  const result = await confirm(preview.ticket);
  expect(result).toMatchObject({version:preview.version,ref,files:"installed",source:"current",recognized:"unknown",ready:"ready"});
  expect(result.usage).toContain("$"+name);
  const [entry,extra] = preview.paths.map(key=>path.join(repo,key));
  expect(parse((await readFile(entry,"utf8")).split("---")[1])).toEqual({ name,description:skill.scenario });
  expect(await readFile(extra,"utf8")).toBe("abc");
  expect(await list()).toEqual([result]);
  expect(await service.installed(sourceId,ref)).toEqual(["goldenmatrix"]);
  expect(await service.installed(randomUUID(),ref)).toEqual([]);
  expect(await service.installed(sourceId,{type:"skill",id:randomUUID()})).toEqual([]);
  expect(await service.installed(sourceId,{type:"agent",id:ref.id})).toEqual([]);
  const again = await plan(ref);
  expect(again.already).toBe(true);
  await expect(confirm(again.ticket)).rejects.toThrow();
  const original = path.join(vault,"skills",ref.id,"bin/run.txt");
  await writeFile(original,"new");
  await writeFile(extra,"user edit");
  expect(await list()).toMatchObject([{version:preview.version,source:"changed",files:"modified"}]);
  expect((await plan(ref)).blocked.length).toBeGreaterThan(0);
  expect(await readFile(extra,"utf8")).toBe("user edit");
  await rm(extra);
  await rm(original);
  expect(await list()).toMatchObject([{source:"removed",files:"missing"}]);
  expect(await readFile(path.join(repo,"main.ts"),"utf8")).toBe("原代码");
});

it("PROJ-05 Skill 兼容性未知不允许安装，不把读权限授予空权限或有写入能力的角色", async () => {
  const {archive,plan,probe,options,scope} = await fixture();
  const ref = await archive("skill");
  const unsupported = createInstall({...options,probe:undefined});
  expect(await unsupported.plan({...scope,ref,client:"codex"})).toMatchObject({mode:"blocked"});
  probe.mockRejectedValueOnce(new Error("不可用"));
  expect(await plan(ref,"claude")).toMatchObject({mode:"blocked"});
  probe.mockResolvedValueOnce({...enabled,version:" "});
  expect(await plan(ref)).toMatchObject({mode:"blocked"});
  probe.mockResolvedValueOnce({...enabled,skill:false});
  expect(await plan(ref)).toMatchObject({mode:"blocked"});
  for (const permissions of [[],["write"],["read","execute"]] as AgentFields["permissions"][]) {
    const role = await archive("agent",{title:"角色"+permissions.join(),agent:{...agent,permissions}});
    expect(await plan(role,"claude")).toMatchObject({mode:"local"});
  }
});

it("PROJ-05 仅关联在客户端适配后须重新确认才新增文件，保留单份记录",async()=>{
  const {archive,plan,probe,list,confirm,repo,records}=await fixture();
  const ref=await archive("skill");
  const flow=await archive("workflow",{workflow});
  await confirm((await plan(flow)).ticket);
  probe.mockResolvedValue({...enabled,skill:false});
  await expect(confirm((await plan(ref)).ticket)).rejects.toThrow();
  const [row]=JSON.parse(await readFile(records,"utf8"));
  await writeFile(records,JSON.stringify([row,...["codex","claude"].map(client=>({...row,ref,client}))]));
  probe.mockResolvedValue(enabled);
  const upgrade=await plan(ref);
  expect(upgrade).toMatchObject({mode:"files",blocked:[],already:false});
  expect(await list()).toMatchObject([{ref:flow,files:"local"},{ref,client:"codex",files:"local"},{ref,client:"claude",files:"local"}]);
  expect(await readdir(repo)).toEqual(["main.ts"]);
  await confirm(upgrade.ticket);
  expect(await list()).toMatchObject([{ref:flow,files:"local"},{ref,client:"codex",files:"installed"}]);
  expect((await plan(ref)).already).toBe(true);
  const role=await archive("agent",{agent:{...agent,dependencies:[ref]}});
  expect((await plan(role)).blocked).toEqual([]);
});

it("PROJ-05 客户端依赖检查须针对该项目、版本和已核实副本，不能代装", async () => {
  const {archive,plan,confirm,list,repo,vault} = await fixture();
  const dependency = await archive("skill");
  const ref = await archive("agent",{agent:{...agent,dependencies:[dependency]}});
  expect((await plan(ref)).blocked.join()).toContain("排查skill");
  expect(await list()).toEqual([]);
  const local = await plan(dependency,"claude");
  await confirm(local.ticket);
  const skillPlan = local;
  expect((await plan(dependency)).already).toBe(true);
  const approved = await plan(ref);
  expect(approved.blocked).toEqual([]);
  await writeFile(path.join(repo,skillPlan.paths[1]),"改动");
  await expect(confirm(approved.ticket)).rejects.toThrow();
  expect((await plan(ref)).blocked.length).toBe(1);
  await writeFile(path.join(repo,skillPlan.paths[1]),"abc");
  const ready = await plan(ref);
  const installed = await confirm(ready.ticket);
  expect(installed).toMatchObject({ready:"unknown",dependencies:["排查skill"]});
  await rm(path.join(repo,skillPlan.paths[1]));
  const roles = (await list()).filter(item=>item.ref.type==="agent");
  expect(roles).toMatchObject([{files:"installed",ready:"missing"}]);
  expect(roles[0].dependencies.join()).toContain("核对");
  await writeFile(path.join(repo,skillPlan.paths[1]),"abc");
  await writeFile(path.join(vault,"skills",dependency.id,"bin/run.txt"),"更新");
  expect((await plan(ref)).blocked.join()).toContain("依赖 Skill");
});

it("PROJ-05 文件工具执行条件未知禁止安装，工作流的重复引用只列一次", async () => {
  const {archive,plan} = await fixture();
  const executor = await archive("tool",{tool:{kind:"file",url:"",purpose:"合并",platform:"Win",version:"1",usage:"选目录",output:"报告"}});
  const step = {...workflow.steps[0],executor};
  const ref = await archive("workflow",{workflow:{...workflow,steps:[step,step]}});
  const result = await plan(ref);
  expect(result.dependencies).toEqual(["排查tool"]);
  expect(result.blocked.join()).toContain("文件工具");
});

it.each([true,false])("PROJ-06 中途失去许可不重放，用户另改部分结果 %s", async changed=>{
  let entry = "";
  const {archive,plan,confirm,list,repo} = await fixture(()=>{
    if (!entry || !existsSync(entry)) return;
    if (changed) writeFileSync(entry,"用户自己改动");
    throw new Error("已失去许可");
  });
  const ref = await archive("skill");
  const before = await plan(ref);
  entry = path.join(repo,before.paths[0]);
  await expect(confirm(before.ticket)).rejects.toThrow("已失去许可");
  const original = entry;
  entry = "";
  if (!changed) {
    expect(await list()).toEqual([]);
    expect(await readdir(repo)).toEqual(["main.ts"]);
  } else {
    expect(await list()).toMatchObject([{files:"unknown",ready:"unknown"}]);
    expect((await plan(ref)).blocked.length).toBe(1);
    expect(await readFile(original,"utf8")).toBe("用户自己改动");
  }
});

it("PROJ-06 重启后按摘要核实最后一次确认，数据损坏拒绝写入", async () => {
  const {archive,plan,confirm,records,list,vault} = await fixture();
  const ref = await archive("skill");
  const before = await plan(ref);
  const installed = await confirm(before.ticket);
  const rows = JSON.parse(await readFile(records,"utf8"));
  rows[0].pending = before.ticket;
  await writeFile(records,JSON.stringify(rows));
  expect(await list()).toEqual([installed]);
  expect(JSON.parse(await readFile(records,"utf8"))[0]).not.toHaveProperty("pending");
  await writeFile(records,"{");
  await expect(list()).rejects.toThrow(/清单/);
  await rm(records);
  await rm(path.join(vault,".solobase/format.json"));
  await expect(plan(ref)).rejects.toThrow(/仓库/);
});

it("PROJ-06 仅中断阶段保留已批准的计划编号，文件变化与依赖状态互不替代", async () => {
  const pending: string[] = [];
  let file = "";
  const {archive,plan,confirm,records,repo,list} = await fixture(()=>{
    if (file && existsSync(file)) {
      const row = JSON.parse(readFileSync(file,"utf8"))[0];
      if (row?.pending) pending.push(row.pending);
    }
  });
  const ref = await archive("skill");
  const before = await plan(ref);
  file = records;
  await confirm(before.ticket);
  expect(pending).toContain(before.ticket);
  expect(JSON.parse(await readFile(records,"utf8"))[0]).not.toHaveProperty("pending");
  expect((await plan(ref)).blocked.join()).toContain("已安装或启用");
  await rm(path.join(repo,before.paths[1]));
  expect(await list()).toMatchObject([{files:"missing",source:"current",ready:"ready"}]);
  expect((await plan(ref)).paths).toEqual([before.paths[1]]);
});

it("PROJ-04 取消、新请求、换库、过期版本及缺归档凭证均不能新增", async () => {
  const {plan,confirm,service,archive,probe,repo,vault,current} = await fixture();
  const ref = await archive("skill");
  const first = await plan(ref);
  const second = await plan(ref);
  await expect(confirm(first.ticket)).rejects.toThrow();
  await service.cancel({ticket:second.ticket});
  await expect(confirm(second.ticket)).rejects.toThrow();
  const reset = await plan(ref);
  service.reset();
  await expect(confirm(reset.ticket)).rejects.toThrow();
  const old = await plan(ref);
  probe.mockResolvedValueOnce({...enabled,version:"test-2"});
  await expect(confirm(old.ticket)).rejects.toThrow();
  const before = await plan(ref);
  await writeFile(path.join(vault,"skills",ref.id,"bin/run.txt"),"新附件");
  await expect(confirm(before.ticket)).rejects.toThrow();
  await expect(plan({type:"skill",id:randomUUID()})).rejects.toThrow();
  const other = await plan(ref);
  current.binding = randomUUID();
  await expect(confirm(other.ticket)).rejects.toThrow();
  expect(await readdir(repo)).toEqual(["main.ts"]);
});

it("PROJ-05 Agent 仅在兼容且权限为只读时转换，绝不接受指令中的权限声明", async () => {
  const {repo,plan,archive,confirm,probe} = await fixture();
  const ref = await archive("agent",{agent});
  const codex = await plan(ref);
  expect(codex.paths).toHaveLength(1);
  expect(codex.paths[0]).toMatch(/^\.codex\/agents\/[a-z0-9-]+\.toml$/);
  await confirm(codex.ticket);
  const body = await readFile(path.join(repo,codex.paths[0]),"utf8");
  expect(body).toContain('sandbox_mode = "read-only"');
  expect(body).toContain("developer_instructions = "+JSON.stringify(agent.instructions));
  const claude = await plan(ref,"claude");
  expect(claude.paths[0]).toMatch(/^\.claude\/agents\/[a-z0-9-]+\.md$/);
  await confirm(claude.ticket);
  const definition = await readFile(path.join(repo,claude.paths[0]),"utf8");
  expect(parse(definition.split("---")[1])).toMatchObject({description:agent.role,tools:"Read, Grep, Glob"});
  expect(definition).toContain(agent.instructions);
  const unsafe = await archive("agent",{title:"写代码",agent:{...agent,permissions:["read","write"]}});
  expect(await plan(unsafe)).toMatchObject({mode:"local",paths:[]});
  probe.mockResolvedValueOnce({...enabled,readOnlyAgent:false});
  expect(await plan(await archive("agent",{agent,title:"另一个角色"}))).toMatchObject({mode:"local",paths:[]});
});

it("PROJ-04～05 缺少引用及间接依赖阻止安装，资料变化让旧计划失效", async () => {
  const {plan,archive,confirm,repo,vault} = await fixture();
  const missing:ResourceRef = {type:"skill",id:randomUUID()};
  const role = await archive("agent",{agent:{...agent,dependencies:[missing]}});
  const blocked = await plan(role);
  expect(blocked.blocked.join()).toContain(missing.id);
  await expect(confirm(blocked.ticket)).rejects.toThrow();
  const flow = await archive("workflow",{workflow:{...workflow,steps:[{...workflow.steps[0],executor:role}]}});
  expect((await plan(flow)).blocked.join()).toContain(missing.id);
  const dependency = await archive("skill");
  const available = await archive("workflow",{title:"关联",workflow:{...workflow,steps:[{...workflow.steps[0],executor:dependency}]}});
  const preview = await plan(available);
  expect(preview.dependencies.join()).toContain("排查skill");
  expect(preview.blocked).toEqual([]);
  await writeFile(path.join(vault,"skills",dependency.id,"bin/run.txt"),"修改");
  await expect(confirm(preview.ticket)).rejects.toThrow();
  expect(await readdir(repo)).toEqual(["main.ts"]);
});

it("PROJ-06 工作流、未适配客户端仅本机关联，解绑保留项目文件，重绑只核对已有副本", async () => {
  const {scope,plan,confirm,archive,service,projects,repo,register,sourceId,vault} = await fixture();
  const ref = await archive("skill");
  for (const item of [await archive("workflow",{workflow}),await archive("agent",{agent})]) {
    const local = await plan(item,"dsh");
    expect(local).toMatchObject({paths:[],mode:"local"});
    expect(local.impact).toContain("仅保存在本机");
    expect(await confirm(local.ticket)).toMatchObject({files:"local",ref:item});
  }
  expect(await readdir(repo)).toEqual(["main.ts"]);
  const file = await plan(ref,"claude");
  expect(file.usage).toContain("/sb-");
  expect(file.paths[2]).toMatch(/^\.claude\/skills\//);
  await confirm(file.ticket);
  expect(await service.list(scope)).toHaveLength(3);
  const pending = await plan(ref);
  await service.unbind({projectId:scope.projectId,confirmed:true});
  await expect(confirm(pending.ticket)).rejects.toThrow();
  await expect(service.list(scope)).rejects.toThrow();
  expect(await projects.list()).toEqual([]);
  expect(await readFile(path.join(repo,file.paths[1]),"utf8")).toBe("abc");
  const rebound = await register("更名");
  expect(await service.list({...scope,projectId:rebound.id})).toMatchObject([{projectId:rebound.id,files:"installed"}]);
  expect(await service.installed(sourceId,ref)).toEqual(["更名"]);
  const second = path.join(root,"other");
  await mkdir(second);
  const {ticket} = await projects.select(second);
  const project = await projects.bind({ticket,name:"另一个项目"});
  expect(await service.list({...scope,projectId:project.id})).toEqual([]);
  await writeFile(path.join(vault,".solobase/format.json"),JSON.stringify({version:1,sourceId:randomUUID()}));
  expect(await service.list({...scope,projectId:rebound.id})).toEqual([]);
});

it("PROJ-04～05 目标已换、范围收窄、确认时同名均拒绝且不覆盖", async () => {
  const {plan,confirm,archive,settings,repo} = await fixture();
  const ref = await archive("agent",{agent});
  const before = await plan(ref);
  settings.deployRepoPath = repo;
  await expect(confirm(before.ticket)).rejects.toThrow();
  settings.deployRepoPath = "";
  await mkdir(path.join(repo,".codex/agents"),{recursive:true});
  const old = await plan(ref);
  await rename(path.join(repo,".codex"),path.join(repo,"prior"));
  await mkdir(path.join(repo,".codex/agents"),{recursive:true});
  await expect(confirm(old.ticket)).rejects.toThrow();
  const next = await plan(ref);
  const existing = path.join(repo,next.paths[0]);
  await writeFile(existing,"本机定义");
  await expect(confirm(next.ticket)).rejects.toThrow();
  expect((await plan(ref)).blocked.join()).toContain("同名");
  expect(await readFile(existing,"utf8")).toBe("本机定义");
});

it("PROJ-05 单一计划核对两端，冲突零写入，部分中断可安全补齐",async()=>{
  const {archive,repo,plan,confirm,list,probe}=await fixture();
  const ref=await archive("skill",{title:"ssh-server-access"});
  const codex=".agents/skills/ssh-server-access/";
  const claude=".claude/skills/ssh-server-access/";
  const before=await plan(ref);
  expect(before.paths).toEqual([codex+"SKILL.md",codex+"bin/run.txt",claude+"SKILL.md",claude+"bin/run.txt"]);
  expect(probe).toHaveBeenCalledWith("claude");
  await mkdir(path.join(repo,claude),{recursive:true});
  await writeFile(path.join(repo,claude,"SKILL.md"),"我的内容");
  await expect(confirm(before.ticket)).rejects.toThrow();
  expect(existsSync(path.join(repo,codex))).toBe(false);
  expect((await plan(ref)).blocked.length).toBeGreaterThan(0);
  await rm(path.join(repo,claude),{recursive:true});
  await confirm((await plan(ref)).ticket);
  await rm(path.join(repo,claude,"bin/run.txt"));
  const repair=await plan(ref,"claude");
  expect(repair.paths).toEqual([claude+"bin/run.txt"]);
  await confirm(repair.ticket);
  expect(await list()).toHaveLength(1);
  expect(await readFile(path.join(repo,claude,"bin/run.txt"),"utf8")).toBe("abc");
  expect(await readFile(path.join(repo,codex,"SKILL.md"),"utf8")).toEqual(await readFile(path.join(repo,claude,"SKILL.md"),"utf8"));
});
