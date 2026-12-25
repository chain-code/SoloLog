import { randomUUID } from "node:crypto";
import path from "node:path";
import type { ProjectModel } from "../model.ts";
import { supportsAiOptions, type AiStatus } from "../contract/ai.ts";
import type { CommandArgs } from "../contract/commands.ts";
import { AppError } from "../contract/errors.ts";
import type { ProjectEvent, ProjectEvidence, ProjectPlan, ProjectPreview, ProjectReceipt, ProjectTurn } from "../contract/projects.ts";
import type { Settings } from "../contract/settings.ts";
import type { ProjectCaptures } from "../library/project.ts";
import type { projectRegistry, Registered } from "../settings/projects.ts";
import { sha256Hex } from "../util/hash.ts";
import { gather, unsafeText, verifiedBytes } from "./evidence.ts";
import { parsePreviews, projectPrompt } from "./preview.ts";

interface Dependencies {
  registry: ReturnType<typeof projectRegistry>;
  settings(): Settings;
  aiStatus(): Promise<AiStatus>;
  binding(): string;
  model?: ProjectModel;
  captures: ProjectCaptures;
  emit(event: ProjectEvent): void;
}

interface Context {
  plan: ProjectPlan;
  projects: Registered[];
  binding: string;
  topic: string;
  previous: string;
  reply?: ProjectTurn;
}
interface StoredTurn extends Context { turn: ProjectTurn }
const expired = () => new AppError("conflict","提炼预览或设置已变化，请重新核对");
const cancelled = () => new AppError("cancelled","已停止项目提炼");
const unavailable = "请提供一个相关文件名、函数名或报错关键词，以便定位可核实的材料。";

const exclude = /(?:不再|不要|不用|取消|排除|忽略|去掉)(?:再)?(?:对照|对比|参考|比较|结合|查看|看)?/;
const narrow = /(?:仅|只)(?:根据|参考|看|用|考虑|提炼|分析)/;
function followUp(last: Context | undefined, binding: string, question: string) {
  if (last?.binding !== binding) return;
  const continuation = /改成|换成|继续|再来|上轮|同样|刚才|也要|前面|保留|第[\d一二三四五六七八九十]+[个份步条]|增加|加一|补充|压缩|精简|调整|上一个/;
  if (last.plan.clarification || continuation.test(question) || narrow.test(question) || exclude.test(question)) return last;
}

function named(row: Registered, question: string) {
  const literal = row.name.replaceAll(".","\\.");
  return new RegExp(`(?<![a-z0-9_-])${literal}(?![a-z0-9_-])`,"i").test(question);
}

function restrictedTo(rows:Registered[],main:Registered,only:string) {
  const wanted = only.split(exclude)[0];
  if (/^\s*(?:本项目|这个项目|当前项目|本仓库|当前仓库)/.test(wanted)) return [main];
  const chosen = rows.filter(row=>named(row,wanted));
  if (chosen.length) return chosen;
  if (/项目|仓库/.test(wanted)) throw new AppError("bad_request","请点名要保留的已接入项目");
  return [main];
}

function constrained(rows:Registered[],main:Registered,question:string,prior?:Context) {
  const only = question.split(narrow)[1];
  const omit = question.split(exclude)[1]?.split(narrow)[0];
  const chosen = only === undefined ? undefined : restrictedTo(rows,main,only);
  if (!omit) return chosen;
  const pool = chosen ?? rows.filter(row=>prior?.projects.some(old=>old.id===row.id));
  return withoutExcluded(pool.length ? pool : [main],omit,chosen ?? [main]);
}

function withoutExcluded(pool:Registered[],omit:string,fallback:Registered[]) {
  const retained = pool.filter(row=>!named(row,omit));
  if (!retained.length) throw new AppError("bad_request","请点名要保留的已接入项目");
  return retained.length < pool.length ? retained : fallback;
}

function selectProjects(rows: Registered[], projectId: string, question: string, prior?: Context) {
  const main = rows.find(row=>row.id===projectId);
  if (!main) throw new AppError("not_found","这个项目尚未接入本机");
  const restricted = constrained(rows,main,question,prior);
  if (restricted) return restricted;
  const compare = /对照|对比|比较|参照|参考|结合|联合|跨项目/.test(question);
  const comparison = compare ? rows.filter(row=>row!==main && named(row,question)) : [];
  if (comparison.length) return [main,...comparison];
  if (/对照|对比|比较/.test(question)) throw new AppError("bad_request","请明确点名要对照的已接入项目");
  if (!prior) return [main];
  return prior.projects.map(old => {
    const current = rows.find(row=>row.id===old.id);
    if (!current) throw expired();
    return current;
  });
}

function sameScope(prior:Context,projects:Registered[],recipient:Settings["ai"]) {
  if (prior.plan.tool!==recipient.tool || prior.plan.model!==recipient.model) return false;
  return prior.projects.length===projects.length && prior.projects.every((old,i)=>old.id===projects[i].id);
}

function selectedPreviews(question:string,previews:ProjectPreview[]) {
  const order = /第([1-9]|10|[一二三四五六七八九十])[份个条]/.exec(question)?.[1];
  if (order) return previews.filter((_,i)=>i+1===(Number(order)||" 一二三四五六七八九十".indexOf(order)));
  const wanted = /(?:只|仅)保留\s*(工作流|文章|工具|Skill|Agent)/i.exec(question)?.[1]?.toLowerCase();
  if (!wanted) return previews;
  const types:Record<string,string> = {工作流:"workflow",文章:"article",工具:"tool"};
  return previews.filter(p=>p.draft.type===(types[wanted]??wanted));
}

// 只延续同一接收方、同一项目和本轮仍可复核的候选。历史对话与本机收集回执不进提示。
function previousTurn(prior:Context|undefined,question:string,evidence:ProjectEvidence[]) {
  if (!prior) return "";
  if (!prior.reply) return prior.topic;
  const current = (source:ProjectEvidence)=>evidence.some(row=>row.project===source.project &&
    row.path===source.path && row.version===source.version && row.excerpt===source.excerpt);
  if (!prior.plan.evidence.every(current)) return prior.topic;
  const selected = selectedPreviews(question,prior.reply.previews);
  const summaries = selected.map(({draft})=>({
    type:draft.type,title:draft.title,
    content:(draft.type==="article" ? draft.body : JSON.stringify(draft[draft.type])).slice(0,1200),
  }));
  return JSON.stringify({topic:prior.topic,clarification:prior.plan.clarification,summaries});
}

function scopes({plan, projects}: Context) {
  const pending = new Map<Registered,string[]>();
  for (const row of projects) {
    const keys = plan.evidence.filter(e=>e.project===row.name).map(e =>
      sha256Hex(JSON.stringify([row.id, plan.tool, plan.model, e.path, e.line, e.end, e.excerpt])));
    const extra = keys.filter(key => !row.grants.includes(key));
    if (extra.length) pending.set(row,extra);
  }
  return pending;
}

async function collectEvidence(projectId:string,projects: Registered[], topic: string, sources: ProjectEvidence[], verify: (row: Registered)=>Promise<void>) {
  const all: ProjectEvidence[] = [];
  let notice = "";
  for (const row of projects) {
    await verify(row);
    const evidence = await gather(row,topic,sources,()=>{ notice="普通检索仅检查前 800 个候选文件，点名文件另行核对。"; });
    if (!evidence.length) return {evidence:[], clarification:row.name+" 未找到足够依据。"+notice+unavailable};
    for (const entry of evidence) {
      all.push({...entry,toolFile:row.id===projectId && entry.toolFile,id:`E${all.length+1}`});
    }
  }
  return {evidence:all,notice};
}

async function recipient(deps: Dependencies, effort: ProjectPlan["effort"]) {
  const settings = deps.settings();
  const options = effort ? {...settings.ai,effort} : settings.ai;
  if (!supportsAiOptions(options, options.model ? await deps.aiStatus() : null)) throw new AppError("bad_request","模型或思考强度不可用，请在 AI 助手设置中重新选择");
  return options;
}

function originOf(source: ProjectEvidence) {
  const range = source.line ? `#L${source.line}-L${source.end}` : "";
  return {path:`${source.project}/${source.path}${range}`,version:source.version};
}

class ProjectService {
  readonly deps: Dependencies;
  readonly plans = new Map<string, Context>();
  readonly turns = new Map<string, StoredTurn>();
  readonly latest = new Map<string, Context>();
  readonly running = new Map<string, { context: Context; controller: AbortController }>();

  constructor(deps: Dependencies) {
    this.deps = deps;
  }

  reset(projectId?: string) {
    const affected = (context: Context) => !projectId || context.projects.some(row => row.id === projectId);
    for (const {context,controller} of this.running.values()) if (affected(context)) controller.abort();
    for (const store of [this.plans,this.latest,this.turns]) {
      for (const [key,value] of store) if (affected(value)) store.delete(key);
    }
  }

  cancel({ticket}: CommandArgs<"projects.cancel">) {
    this.plans.delete(ticket);
    this.running.get(ticket)?.controller.abort();
  }

  async prepare({projectId,question,effort}: CommandArgs<"projects.prepare">): Promise<ProjectPlan> {
    const binding = this.deps.binding();
    if (unsafeText(question)) throw new AppError("bad_request","请移除凭据和绝对路径，改用相对文件名");
    const options = await recipient(this.deps,effort);
    this.deps.emit({projectId,stage:"reading"});
    const prior = followUp(this.latest.get(projectId),binding,question);
    const projects = selectProjects(await this.deps.registry.list(),projectId,question,prior);
    const context = prior && sameScope(prior,projects,options) ? prior : undefined;
    const topic = [context?.topic,question].filter(Boolean).join("\n").slice(-4000);
    const material = await collectEvidence(projectId,projects,topic,prior?.plan.evidence ?? [],this.deps.registry.verify);
    const previous = previousTurn(context,question,material.evidence);
    await this.deps.registry.registered(projects);
    if (binding!==this.deps.binding()) throw expired();
    const plan: ProjectPlan = {ticket:randomUUID(),projectId,question,...options,...material,consent:[]};
    const ctx = {plan,projects,binding,topic,previous};
    plan.consent = [...scopes(ctx).keys()].map(row=>row.name);
    if (plan.clarification) this.latest.set(projectId,ctx);
    else this.plans.set(plan.ticket,ctx);
    return plan;
  }

  check(ctx: Context, controller: AbortController) {
    if (controller.signal.aborted) throw cancelled();
    const ai = this.deps.settings().ai;
    if (ctx.binding !== this.deps.binding() || ai.tool!==ctx.plan.tool || ai.model!==ctx.plan.model) throw expired();
  }

  async recheck(ctx: Context) {
    for (const project of ctx.projects) {
      await this.deps.registry.verify(project);
      for (const source of ctx.plan.evidence.filter(e=>e.project===project.name)) await verifiedBytes(project.root,source);
    }
  }

  async send({ticket,approved}: CommandArgs<"projects.send">): Promise<ProjectTurn> {
    const ctx = this.plans.get(ticket);
    this.plans.delete(ticket);
    if (!ctx) throw expired();
    if (!approved && ctx.plan.consent.length) throw cancelled();
    if (!this.deps.model) throw new AppError("not_configured","请先配置项目提炼客户端");
    const controller = new AbortController();
    const {projectId,question,tool,model,effort} = ctx.plan;
    this.running.set(ticket,{context:ctx,controller});
    try {
      this.check(ctx,controller);
      await this.recheck(ctx);
      this.check(ctx,controller);
      if (ctx.plan.consent.length) await this.deps.registry.approve(scopes(ctx));
      const projects = await this.deps.registry.registered(ctx.projects);
      if (scopes({...ctx,projects}).size) throw expired();
      this.check(ctx,controller);
      this.deps.emit({projectId,stage:"thinking"});
      const prompt = projectPrompt(ctx.plan,ctx.previous);
      const output = await this.deps.model({tool,model,effort,prompt,signal:controller.signal});
      this.check(ctx,controller);
      const result = parsePreviews(output,ctx.plan.evidence);
      const message = [ctx.plan.notice,result.message].filter(Boolean).join("\n");
      const turn = {id:randomUUID(),question,tool,model,effort,...result,message};
      const plan = turn.previews.length ? ctx.plan : {...ctx.plan,clarification:turn.message};
      this.latest.set(projectId,{...ctx,plan,reply:turn});
      this.turns.set(turn.id,{...ctx,turn});
      return turn;
    } finally {
      this.running.delete(ticket);
    }
  }

  async attachment(ctx: Context, preview: ProjectPreview) {
    if (!preview.file) return;
    const row = ctx.projects.find(project=>project.name===preview.file!.project)!;
    await this.deps.registry.verify(row);
    const bytes = await verifiedBytes(row.root,preview.file,true);
    if (bytes) return {bytes,path:path.basename(preview.file.path),purpose:preview.draft.tool!.purpose};
  }

  async capture(ctx: StoredTurn, preview: ProjectPreview, origin?: boolean): Promise<ProjectReceipt> {
    const {requestId,draft,sources} = preview;
    const {binding,plan:{projectId}} = ctx;
    try {
      const prior = await this.deps.captures.status(binding,projectId,requestId);
      if (prior.status !== "unknown" || origin===undefined) return {requestId,result:prior};
      const file = await this.attachment(ctx,preview);
      const result = await this.deps.captures.store(binding,{
        projectId,requestId,draft,attachment:file,origin:origin ? sources.map(originOf) : undefined,
      });
      return {requestId,result,warning:preview.file && !file ? "原件缺失，已保留说明，请在收集箱补齐文件" : undefined};
    } catch (error) {
      return {requestId,error:error instanceof AppError ? error.message : "核对收集结果失败，请重试"};
    }
  }

  async receipts(input: CommandArgs<"projects.status">, origin?: boolean) {
    const ctx = this.turns.get(input.turnId);
    if (!ctx || ctx.binding!==this.deps.binding() || ctx.plan.projectId!==input.projectId) throw expired();
    const chosen = ctx.turn.previews.filter(item=>!input.requestId || item.requestId===input.requestId);
    if (!chosen.length) throw expired();
    if (origin!==undefined) this.deps.emit({projectId:input.projectId,stage:"collecting"});
    const rows: ProjectReceipt[] = [];
    for (const preview of chosen) rows.push(await this.capture(ctx,preview,origin));
    return rows;
  }
}

export function createProjects(deps: Dependencies) {
  const service = new ProjectService(deps);
  const { registry } = deps;
  return {
    list: async () => (await registry.list()).map(({id,name,root})=>({id,name,path:root})),
    select: registry.select, bind: registry.bind,
    project: registry.project,
    async unbind(projectId: string) {
      await registry.unbind(projectId);
      service.reset(projectId);
    },
    reset: () => service.reset(),
    prepare: (input: CommandArgs<"projects.prepare">) => service.prepare(input),
    send: (input: CommandArgs<"projects.send">) => service.send(input),
    cancel: (input: CommandArgs<"projects.cancel">) => service.cancel(input),
    status: (input:CommandArgs<"projects.status">) => service.receipts(input),
    collect: (input:CommandArgs<"projects.collect">) => service.receipts(input,input.origin),
  };
}
