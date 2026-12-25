import pLimit from "p-limit";
import type { InstallationSource, installationAccess } from "../library/installation.ts";
import { conflict, AppError } from "../contract/errors.ts";
import { randomUUID } from "node:crypto";
import type { CommandArgs } from "../contract/commands.ts";
import { installInputs, type InstallPlan, type InstallProbe } from "../contract/install.ts";
import type { Registered } from "../settings/projects.ts";
import { sha256Hex } from "../util/hash.ts";
import { adapt, supportFor } from "./adapters.ts";
import { same } from "../contract/resources.ts";
import { active, checkSkills, ledger, location, verifyRecord, type RecordEntry } from "./records.ts";
import { requirements } from "./source.ts";
import { inspectTarget, receipt, statusOf, writeTargets, type Part } from "./target.ts";

interface Dependencies {
  dataDir: string;
  projects: {
    project(id:string): Promise<Registered>;
    unbind(id:string): Promise<void>;
  };
  access: ReturnType<typeof installationAccess>;
  binding(): string;
  probe?: InstallProbe;
}
type Request = CommandArgs<"install.plan">;
interface Approval { ticket: string; request: Request; fingerprint: string }
const expired = (): never => conflict("安装计划、客户端或目标已变化，请重新核对");

async function duplicate(files: InstallationSource, project: Registered, entries: RecordEntry[], request: Request, installing:boolean) {
  const { ref,client } = request;
  const existing = entries.find(row=>same(row.ref,ref) && (ref.type==="workflow" || row.client===client));
  if (!existing || (installing && !existing.items.length)) return;
  const state = await verifyRecord(files,project,entries,existing);
  const intact = state.source==="current" && ["installed","local"].includes(state.files);
  return intact ? "该项目已安装或启用，请从项目清单查看" : "已存在安装记录，请先核对本机副本。不会自动覆盖";
}

async function inspect(project: Registered, paths: string[], blocked: string[], repair:readonly string[]=[]) {
  if (!paths.length || blocked.length) return;
  try {
    return await inspectTarget(project.root,paths,repair);
  } catch (error) {
    blocked.push(error instanceof AppError ? error.message : "无法核实目标，请检查目录和文件权限");
  }
}

async function compatibility(probe:InstallProbe | undefined,{ref,client}:Request) {
  if (ref.type!=="skill") return supportFor(probe,client);
  const [codex,claude]=await Promise.all([supportFor(probe,"codex"),supportFor(probe,"claude")]);
  return {
    version:"Codex "+(codex.version||"未检测到")+" · Claude Code "+(claude.version||"未检测到"),
    skill:codex.skill && claude.skill,readOnlyAgent:false,
  };
}

// 只补同项目同来源的安装。已存在但没有对应回执的目录仍走全新安装的冲突检查。
async function missingParts(root:string,previous:RecordEntry[],parts:Part[],blocked:string[]) {
  const known=previous.flatMap(row=>row.items);
  if(!known.length || !parts.length)return parts;
  const digests=new Map(parts.map(p=>[p.path,receipt(p).digest]));
  const conflict="已存在不同版本或改动，请核对本机文件。不会自动覆盖";
  if(known.some(f=>digests.get(f.path)!==f.digest)){
    blocked.push(conflict);
    return [];
  }
  const missing:Part[]=[];
  for(const part of parts){
    const status=await statusOf(root,[receipt(part)]);
    if(status==="missing")missing.push(part);
    else if(status!=="installed" || !known.some(f=>f.path===part.path)){
      blocked.push(conflict);
      return [];
    }
  }
  if(!missing.length)blocked.push("该项目已安装或启用，请从项目清单查看");
  return missing;
}

function priorInstallation(entries:RecordEntry[],ref:Request["ref"]) {
  const prior=ref.type==="skill"?entries.filter(row=>same(row.ref,ref) && row.items.length):[];
  const knownPaths=prior.flatMap(row=>row.items.map(file=>file.path));
  return {prior,knownPaths,previousName:knownPaths[0]?.split("/")[2]};
}

async function prepareFiles(files:InstallationSource,request:Request,project:Registered,entries:RecordEntry[],support:Awaited<ReturnType<typeof compatibility>>){
  const {ref,client}=request;
  const item=await files.original(ref,client);
  const {prior,previousName,knownPaths}=priorInstallation(entries,ref);
  const {parts:all,impact,usage}=await adapt(files,item,client,support,previousName);
  const mode=all.length?"files":ref.type==="skill"?"blocked":"local";
  const existing=ref.type==="skill"?undefined:await duplicate(files,project,entries,request,all.length>0);
  const required=await requirements(files,item);
  if(all.length)await checkSkills(entries,project,client,required);
  const blocked=required.flatMap(dep=>dep.problem?[dep.problem]:[]);
  if(existing)blocked.push(existing);
  if(mode==="blocked")blocked.push(impact);
  const parts=await missingParts(project.root,prior,all,blocked);
  return {item,mode,existing,impact,usage,all,parts,blocked,required,knownPaths} as const;
}

async function preview(deps: Dependencies, files: InstallationSource, rows: RecordEntry[], request: Request, ticket: string) {
  const {projectId,client,ref} = request;
  const support = await compatibility(deps.probe,request);
  const project = await deps.projects.project(projectId);
  const sourceId = await files.sourceId();
  const entries = active(rows,project,sourceId);
  const {item,mode,existing,impact,usage,all,parts,blocked,required,knownPaths}=
    await prepareFiles(files,request,project,entries,support);
  const retained=all.filter(p=>!parts.includes(p)).map(p=>p.path);
  const paths = parts.map(part=>part.path);
  const target = await inspect(project,paths,blocked,knownPaths);
  const version=item.version;
  const title=item.abilityInfo?.title || item.title;
  const plan: InstallPlan = {
    ticket,projectId,project:project.name,ref,title,version,client,clientVersion:support.version,
    root:project.root,retained,mode,paths,dependencies:required.map(dep=>dep.title),impact,usage,blocked,already:!!existing || !!(knownPaths.length && all.length && !parts.length),
  };
  const record: RecordEntry = {
    sourceId,projectId,project:project.name,location:location(project),ref,title,version,client,usage,
    items:all.map(receipt),pending:parts.length ? ticket : undefined,dependencies:required.map(({title,version})=>({title,version})),
  };
  const fingerprint = sha256Hex(JSON.stringify([request,plan,record,target && [...target.existing]]));
  return {project,record,plan,target,parts,fingerprint,entries};
}

class Approvals {
  ticket?: string;
  current?: Approval;

  reset() {
    this.ticket = undefined;
    this.current = undefined;
  }

  check(ticket: string, binding: string, deps: Dependencies, files: InstallationSource) {
    files.check();
    if (this.ticket!==ticket || binding!==deps.binding()) expired();
  }

  take(input: CommandArgs<"install.confirm">) {
    const saved = this.current;
    if (!saved || saved.ticket!==input.ticket || input.confirmed!==true) return expired();
    this.current = undefined;
    return saved;
  }
}

/** 关联升级为正式安装后，替换同一来源、项目与客户端下的旧关联。 */
function savedRecords(rows:RecordEntry[],entries:RecordEntry[],record:RecordEntry) {
  const replaced = new Set(entries.filter(row=>same(row.ref,record.ref) &&
    (record.ref.type==="skill" || (row.client===record.client && !row.items.length))));
  return [...rows.filter(row=>!replaced.has(row)),record];
}

async function commitFiles(result:Awaited<ReturnType<typeof preview>>,guard:()=>void,revert:()=>Promise<void>){
  const {target,record,parts,project}=result;
  if(!target)return;
  try{
    await writeTargets(project.root,parts,target,guard);
    if(await statusOf(project.root,record.items)!=="installed") expired();
  }catch(error){
    // 仅在确认未留下任何目标时撤销过渡记录。无法判定时保留记录供复核。
    if(await inspect(project,result.plan.paths,[],target.repair)) await revert();
    throw error;
  }
  delete record.pending;
}

export function createInstall(deps: Dependencies) {
  const log = ledger(deps.dataDir);
  const serialize = pLimit(1);
  const approvals = new Approvals();
  const reset = () => approvals.reset();

  async function plan(input: Request) {
    reset();
    const id = randomUUID();
    approvals.ticket = id;
    const request = installInputs["install.plan"].parse(input);
    return serialize(()=>deps.access(request.binding,async files=>{
      const result = await preview(deps,files,await log.read(),request,id);
      approvals.check(id,request.binding,deps,files);
      if (!result.plan.blocked.length) approvals.current = {ticket:id,request,fingerprint:result.fingerprint};
      return result.plan;
    }));
  }

  async function commit(files: InstallationSource, saved: Approval) {
    const rows = await log.read();
    const result = await preview(deps,files,rows,saved.request,saved.ticket);
    if (result.plan.blocked.length || result.fingerprint!==saved.fingerprint) expired();
    const {project,record,target} = result;
    const guard = () => approvals.check(saved.ticket,saved.request.binding,deps,files);
    guard();
    const next = savedRecords(rows,result.entries,record);
    await log.save(next);
    if (target) {
      await commitFiles(result,guard,()=>log.save(rows));
      await log.save(next);
    }
    return verifyRecord(files,project,result.entries,record);
  }

  async function confirm(input: CommandArgs<"install.confirm">) {
    const saved = approvals.take(input);
    return serialize(()=>deps.access(saved.request.binding,files=>commit(files,saved)));
  }

  async function list({projectId,binding}: CommandArgs<"install.list">) {
    return serialize(()=>deps.access(binding,async files=>{
      const project = await deps.projects.project(projectId);
      const rows = await log.read();
      const before = JSON.stringify(rows);
      const result = [];
      const entries = active(rows,project,await files.sourceId());
      for (const entry of entries) result.push(await verifyRecord(files,project,entries,entry));
      if (JSON.stringify(rows)!==before) await log.save(rows);
      return result;
    }));
  }

  async function unbind(input: CommandArgs<"install.unbind">) {
    const {projectId} = installInputs["install.unbind"].parse(input);
    reset();
    return serialize(async()=>{
      await deps.projects.unbind(projectId);
      await log.detach(projectId);
    });
  }

  async function cancel(input: CommandArgs<"install.cancel">) {
    if (input.ticket===approvals.ticket) reset();
  }

  return {plan,confirm,list,cancel,unbind,installed:log.installed,reset};
}
