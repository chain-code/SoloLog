import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import isPathInside from "is-path-inside";
import { LIBRARIES } from "../contract/libraries.ts";
import { publicationInputs, type PublishApproval, type PublishReview, type ReviewRequest } from "../contract/publication.ts";
import type { Settings } from "../contract/settings.ts";
import { inspectRepo } from "../git/git.ts";
import type { WorkspaceAccess } from "../vault/access.ts";
import { repoResource, type JobContext, type JobSpec } from "../jobs/runner.ts";
import { checkConnections } from "../settings/vaultCheck.ts";
import { example } from "../site/example.ts";
import { entries } from "./projection.ts";
import { sha256Hex } from "../util/hash.ts";
import { pathKey } from "../util/locks.ts";
import { inspectFormat } from "../vault/format.ts";
import type { WorkspaceFiles } from "../vault/workspace.ts";
import { digest } from "./artifacts.ts";
import { baseline, localBaseline, removals, saveBaseline } from "./baseline.ts";
import { buildSite } from "./build.ts";
import { identity } from "./identity.ts";
import { counts, rememberRoutes, snapshot } from "./snapshot.ts";
import { complete, deliver, deployment, localPublication } from "./target.ts";

interface Options {
  dataDir:string;
  themePath?:string;
  settings:()=>Settings;
  access:WorkspaceAccess;
}

function changed():never {
  throw new Error("发布范围、来源、设置或部署基线已变化，请重新检查公开范围");
}

async function connected(options:Options) {
  const settings = options.settings();
  if (!settings.deployRepoPath || !settings.hugoProjectPath) throw new Error("请补全站点发布设置");
  const checked = await checkConnections(settings,settings,inspectRepo);
  const data = pathKey(await realpath(options.dataDir));
  for (const dir of [checked.vaultPath,checked.deployRepoPath,checked.hugoProjectPath]) {
    const root = pathKey(dir!);
    if (data===root || isPathInside(data,root) || isPathInside(root,data)) throw new Error("站点、资料和应用数据目录必须独立");
  }
  const binding = sha256Hex(JSON.stringify([checked,settings.vaultBranch,settings.deployBranch,settings.buildCommand]));
  return {settings,binding};
}

async function inspect(options:Options,files:WorkspaceFiles,request:ReviewRequest) {
  const {sourceId:source} = await inspectFormat(files.root);
  if (!source) throw new Error("请先核对资料仓库格式");
  const {settings,binding} = await connected(options);
  const build = await identity(settings,options.themePath ?? "");
  const target = await deployment(settings,options.dataDir);
  const old = await baseline(options.dataDir,source,target);
  const {prior:deployed = target} = target;
  const previous = Object.keys(deployed.files).sort();
  const missing = !old && Boolean(deployed.head || previous.length);
  const summary = {
    binding:request.binding,selected:request.selected,previous:missing ? previous : [],branch:target.branch,target:target.remote,
    command:settings.buildCommand,theme:`SoloBase ${build.theme.version} · Hextra ${build.theme.hextra} · ${build.actual}`,
    appearance:!!old && old.revision!==build.revision,
  };
  return {summary,source,target,deployed,build,old,missing,binding};
}

async function prepare(options:Options,files:WorkspaceFiles,request:ReviewRequest) {
  const context = await inspect(options,files,request);
  const {target,old,missing,summary,build} = context;
  if (missing && !request.fullReview) {
    const review:PublishReview = {...summary,ticket:"",items:[],reused:[],withdrawn:[],counts:await counts(files),
      fullReview:true,stale:[],notice:"缺少与部署提交一致的上版记录，无法沿用旧栏目。请切换至全站更新。"};
    return {review};
  }
  if (request.fullReview && request.selected.length!==LIBRARIES.length) throw new Error("切换至全站更新需要选择全部栏目");
  const result = await snapshot(files,request.selected,old?.record);
  const {record,items,reused,withdrawn,counts:statistics} = result;
  const changes = removals(context.deployed.files,record,!!old);
  const notice = [target.recovery,missing ? "已切换至全站更新，系统将核对旧地址、附件及移除清单。" : "",
    "站点地址 "+build.base+"，只使用内置离线主题，旧工程的模板和静态目录不会复制。"].filter(Boolean).join(" ");
  const review:PublishReview = {...summary,...changes,ticket:randomUUID(),fullReview:false,
    items,reused,withdrawn,counts:statistics,notice};
  const token = sha256Hex(JSON.stringify([context.binding,build.revision,context.source,result.fingerprint,target.identity,
    target.head,target.tip,digest(target.files),target.pending,old?.revision,changes]));
  return {review,plan:{...context,...result,token}};
}

type Plan = NonNullable<Awaited<ReturnType<typeof prepare>>["plan"]>;
type Ticket = {request:ReviewRequest;token:string;review:PublishReview};

async function recheck(options:Options,request:ReviewRequest,plan:Plan) {
  const {settings,binding} = await connected(options);
  if (binding!==plan.binding || (await identity(settings,options.themePath ?? "")).revision!==plan.build.revision) changed();
  await options.access(request.binding,async files=>{
    if ((await inspectFormat(files.root)).sourceId!==plan.source) changed();
    const current = await snapshot(files,request.selected,plan.old?.record);
    if (current.fingerprint!==plan.fingerprint) changed();
  });
}

async function execute(options:Options,ticket:Ticket,job:JobContext) {
  job.stage("build");
  const {request} = ticket;
  const plan = await options.access(request.binding,async files=>{
    const next = await prepare(options,files,request);
    if (!next.plan || next.plan.token!==ticket.token) changed();
    job.checkCancelled();
    await rememberRoutes(files,next.plan.record);
    return next.plan;
  });
  const {target,source,record,build} = plan;
  return buildSite(job,plan,async (output,files)=>{
    const head = await deliver(job,target,output,files,()=>recheck(options,request,plan));
    await saveBaseline(options.dataDir,target,{source,target:target.identity,head,files,revision:build.revision,record});
    await complete(target);
    return {status:"success" as const,message:"已推送，待核实 · "+head};
  });
}

function authorized(ticket:Ticket|undefined,input:PublishApproval):ticket is Ticket {
  if (!ticket || !input.confirmed || ticket.review.ticket!==input.ticket) return false;
  return input.binding===ticket.request.binding && JSON.stringify(input.clean ?? [])===JSON.stringify(ticket.review.stale);
}

/** 单窗口只保留最近一次核对。确认不接受界面提供的路径、内容或命令。 */
export function createPublication(options:Options) {
  let ticket:Ticket|undefined;
  let generation = 0;
  function reset() {
    generation++;
    ticket = undefined;
  }
  async function review(input:ReviewRequest) {
    reset();
    const start = generation;
    const request = publicationInputs["publish.review"].parse(input);
    const result = await options.access(request.binding,files=>prepare(options,files,request));
    if (generation!==start) changed();
    if (result.plan) ticket = {request,token:result.plan.token,review:structuredClone(result.review)};
    return result.review;
  }
  function spec(input:PublishApproval):JobSpec {
    const current = ticket;
    if (!authorized(current,input)) changed();
    reset();
    const settings = options.settings();
    const paths = [{label:"资料仓库",path:settings.vaultPath},{label:"Hugo 工程",path:settings.hugoProjectPath},
      {label:"部署仓库",path:settings.deployRepoPath}];
    // access 只在读取和复核资料期间持锁。独立构建时允许用户上传资料。
    return {kind:"publish",resources:[repoResource(settings.hugoProjectPath),repoResource(settings.deployRepoPath)],
      paths,run:job=>execute(options,current,job)};
  }
  async function published(source:string,ref:{type:string;id:string}) {
    const settings = options.settings();
    if (!settings.deployRepoPath) return;
    try {
      const prior = await localBaseline(options.dataDir,source,await localPublication(settings));
      if (prior) return entries(prior.record.batch).get(ref.id)?.type===ref.type;
    } catch {
      // 本机部署目录不可用时不能据当前开关断言无影响。
      return undefined;
    }
  }
  return {counts:(binding:string)=>options.access(binding,counts),review,spec,example:()=>example(options.themePath),published,reset};
}
