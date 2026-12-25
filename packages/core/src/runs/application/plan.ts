import { stale } from "../domain/progress.ts";
import { randomUUID } from "node:crypto";
import { AppError } from "../../contract/errors.ts";
import type { ResourceDetail } from "../../contract/library.ts";
import { packageType, resourceKey, type ResourceRef } from "../../contract/resources.ts";
import type { RunArgs, RunSource, RunStep, RunView } from "../../contract/runs.ts";
import type { Settings } from "../../contract/settings.ts";
import { credential } from "../../util/credential.ts";
import { sha256Hex } from "../../util/hash.ts";
import type { RunDependencies } from "../dependencies.ts";
import { toolFiles, website } from "./tools.ts";

type Client = Settings["ai"]["tool"];
type Input = RunArgs<"runs.prepare">;
export type Material = { source: RunSource; body: string };
export type Executor = { item: ResourceDetail; materials: Material[] };
export type Plan = {
  view: RunView; digest: string; ai: Settings["ai"];
  executors: (Executor | null)[]; references: Material[];
};

const sourceOf = ({ type, id, title, version }: RunSource): RunSource => ({ type, id, title, version });

function material(item: ResourceDetail): Material {
  const draft = item.draft;
  let body = item.description;
  if (item.type === "skill") body = draft!.body || JSON.stringify(draft!.skill);
  if (item.type === "agent") body = draft!.agent!.instructions;
  if (item.type === "workflow") body = JSON.stringify(draft!.workflow);
  if (item.type === "tool") body = JSON.stringify(draft!.tool);
  return { source: sourceOf(item), body };
}

async function reference(deps: RunDependencies, binding: string, ref: ResourceRef, client:Client, blocked:string[]): Promise<Material> {
  if (ref.type !== "article") {
    const item=await deps.detail({ binding, ref },client);
    blocked.push(...item.missing);
    return material(item);
  }
  const { title, version, body } = await deps.article(binding, ref);
  return { source: { ...ref, title, version }, body };
}

function instructions(item: ResourceDetail): RunStep {
  const draft = item.draft!;
  const base = { executor: sourceOf(item), permissions: [] };
  switch (item.type) {
    case "skill":
      return { ...base, action: draft.body || draft.skill.steps.join(" → "), expected: draft.skill.result };
    case "agent":
      return { ...base, action: draft.agent!.role, expected: "角色答复", permissions: draft.agent!.permissions };
    default:
      return { ...base, action: draft.tool!.purpose, expected: draft.tool!.output, url: website(item) };
  }
}

function checkStep(view: RunView, index: number, ai: Settings["ai"], enabled: boolean, materials: Material[]) {
  const step = view.steps[index];
  const prefix = `第 ${index + 1} 步：`;
  const type = step.executor!.type;
  if (type === "tool") {
    if (step.url) view.effects.push(prefix + "系统浏览器打开 " + step.url + "，不发送交接内容");
    else view.blocked.push(prefix + "网址不安全或文件缺少受控执行环境，仅可核对和定位原件");
    return;
  }
  if (!enabled) view.blocked.push(prefix + "缺少可用的 AI 客户端");
  if (type === "agent" && materials.length && !step.permissions.includes("read")) {
    view.blocked.push(prefix + "角色未声明读取依赖或附加资料权限");
  }
  const model = [ai.tool, ai.model, ai.effort].filter(Boolean).join(" · ");
  view.effects.push(prefix + `交给 ${model} 生成文本，仅使用本步输入和已核对材料，不调用工具、不写文件`);
}

function dependencyReader(deps: RunDependencies, binding: string, view: RunView, client:Client) {
  const loaded = new Map<string, ResourceDetail>();
  async function required(ref: ResourceRef, prefix: string) {
    const key = resourceKey(ref);
    try {
      if (!loaded.has(key)) {
        const detail = await deps.detail({ binding, ref },client);
        loaded.set(key, detail);
        view.dependencies.push(sourceOf(detail));
      }
      const item = loaded.get(key)!;
      for (const error of item.missing) view.blocked.push(prefix + error);
      return item;
    } catch {
      view.blocked.push(prefix + "缺少或无法核对 " + key);
    }
  }
  return required;
}

async function abilities(item: ResourceDetail, required: ReturnType<typeof dependencyReader>, prefix: string) {
  const materials: Material[] = [];
  if (item.type === "agent") {
    for (const dep of item.dependencies) {
      const ability = await required(dep, prefix);
      if (ability) materials.push(material(ability));
    }
  }
  return { item, materials };
}

/** 工作流只解析直接执行者，角色只读取声明的 Skill 和工具说明，不向角色传整份工作流。 */
async function participants(ref:ResourceRef, root: ResourceDetail, view: RunView, required:ReturnType<typeof dependencyReader>) {
  const definitions = root.type === "workflow" ? root.draft!.workflow!.steps : [{executor: ref}];
  const executors: Plan["executors"] = [];
  for (const [i, definition] of definitions.entries()) {
    const prefix = `第 ${i + 1} 步：`;
    const ref = definition.executor;
    const item = root.type === "workflow" ? ref && await required(ref, prefix) : root;
    const step = item ? instructions(item) : { executor: null, action: "", expected: "", permissions: [] };
    if ("action" in definition) {
      step.action = definition.action;
      step.expected = definition.output;
    }
    view.steps.push(step);
    executors.push(item ? await abilities(item, required, prefix) : null);
  }
  return executors;
}

function inspect(view: RunView, executors: Plan["executors"], references: Material[], ai: Settings["ai"], enabled: boolean) {
  for (const [i, executor] of executors.entries()) {
    if (!executor) continue;
    const materials = references.concat(executor.materials);
    const inputs = [view.steps[i], material(executor.item), ...materials];
    if (credential(JSON.stringify(inputs))) view.blocked.push(`第 ${i + 1} 步：材料可能包含凭据，请先移除`);
    checkStep(view, i, ai, enabled, materials);
  }
}

export async function plan(deps: RunDependencies, args: Input): Promise<Plan> {
  if (!packageType.safeParse(args.ref.type).success) throw new AppError("bad_request", "请选择正式工具、Skill、Agent 或工作流");
  const ai = deps.settings().ai;
  const root = await deps.detail({ binding: args.binding, ref: args.ref },ai.tool);
  if (root.version !== args.version) stale();
  const references: Material[] = [];
  const view: RunView = {
    token: randomUUID(), source: sourceOf(root), input: args.input, files: toolFiles(root),
    references: [], dependencies: [], blocked: [...root.missing],
    steps: [], effects: [], state: "ready", index: 0,
  };
  if (root.type !== "tool" && !args.input.trim()) view.blocked.push("请补充本次输入");
  if (credential(args.input)) view.blocked.push("输入可能包含凭据，请先移除");
  for (const ref of args.references) references.push(await reference(deps,args.binding,ref,ai.tool,view.blocked));
  view.references=references.map(item=>item.source);
  const executors = await participants(args.ref,root,view,dependencyReader(deps,args.binding,view,ai.tool));
  inspect(view, executors, references, ai, Boolean(deps.model));
  const digest = sha256Hex(JSON.stringify({ ...view, token: undefined }));
  return { view, digest, executors, references, ai };
}
