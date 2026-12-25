import { packagePath } from "../../vault/locations.ts";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { validateAgent } from "../domain/agent.ts";
import type { ResourceDetail } from "../../contract/library.ts";
import { abilityInfoSchema, agentSchema, cardAddress, packageType, toolSchema, workflowSchema, type PackageType, type ResourceRef } from "../../contract/resources.ts";
import { emptySkill, nativeFiles as names, sourceSchema, type DraftInput, type SkillFile } from "../../contract/workspace.ts";
import { skillEntry } from "./skill.ts";
import { validateTool } from "../domain/tool.ts";
import { sha256Hex } from "../../util/hash.ts";
import { resolveSource } from "../../vault/identities.ts";
import type { Addition } from "../../vault/transaction.ts";
import { conflict, fileInfo, fileRecord, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { validateWorkflow } from "../domain/workflow.ts";
import { destination, readSkill, resultOf } from "./records.ts";

const metadata = z.object({
  abilityInfo:abilityInfoSchema.optional(),
  directories:z.array(z.string()).optional(),
  added: z.number().optional(), note: z.string().optional(),
  folder: z.string(), private: z.boolean(), source: sourceSchema.optional(), files: z.array(fileRecord),
}).strict();
export const folded = (value: string) => value.trim().normalize("NFC").toLowerCase();
export const pkgDir = (type: PackageType, id: string) => `${type}s/${z.uuid().parse(id)}`;
export const pkgMeta = (type: PackageType, id: string) => `.solobase/${pkgDir(type,id)}.json`;
export const nativeFile = (type: PackageType, name: string) => names[type].some(item => folded(item) === folded(name));

function definitions(input: DraftInput, files: SkillFile[]): Addition[] {
  const { title, id } = input;
  if (!title.trim()) invalid("请填写名称", "title");
  switch (input.type) {
    case "tool": {
      const tool = toolSchema.parse(input.tool);
      validateTool(tool, files);
      return [{ key: "tool.yaml", data: stringify({ title, ...tool }) }];
    }
    case "agent": {
      const agent = agentSchema.parse(input.agent);
      validateAgent(agent, id);
      const { instructions, ...config } = agent;
      return [{ key: "agent.yaml", data: stringify({ title, ...config }) }, { key: "instructions.md", data: instructions }];
    }
    case "workflow": {
      const workflow = workflowSchema.parse(input.workflow);
      validateWorkflow(workflow, id);
      return [{ key: "workflow.yaml", data: stringify({ title, ...workflow }) }];
    }
    case "skill":
      return [{ key: "SKILL.md", data: skillEntry(title, input.skill, files.map(item => item.path)) }];
    default: return invalid("文章沿用知识库维护");
  }
}

function distinct(paths: string[]) {
  const seen = new Set<string>();
  for (const path of paths.map(relativeName).map(folded).sort()) {
    const parts = path.split("/");
    if (seen.has(path) || parts.some((_, i) => i && seen.has(parts.slice(0,i).join("/")))) invalid("组成文件路径重复");
    seen.add(path);
  }
}

export function packagePlan(input: DraftInput, files: SkillFile[], attachments: Addition[], card?: { added?:number; note?:string; original?:string; directories?:string[]; abilityInfo?:ResourceDetail["abilityInfo"] }) {
  const { id, private: own, source, folder } = input;
  const type = packageType.parse(input.type);
  const entries = type === "skill" && card?.original ? [{ key:"SKILL.md", data:input.body }] : definitions(input, files);
  const parts = [...entries, ...attachments];
  distinct(parts.map(item => item.key));
  const list = type === "skill" ? files.map(({ path, purpose }) => ({ path, purpose })) : files;
  return [
    ...parts.map(item => ({ key: pkgDir(type,id) + "/" + item.key, data: item.data })),
    { key: pkgMeta(type,id), data: JSON.stringify({ folder, private: own, source, files: list, ...card }) },
  ];
}

function dependencies(draft: DraftInput): ResourceRef[] {
  if (draft.agent) return draft.agent.dependencies;
  return draft.workflow?.steps.flatMap(step => step.executor ? [step.executor] : []) ?? [];
}

function detail(draft: DraftInput, files: SkillFile[], version: string, inherited: boolean): ResourceDetail {
  const { id, type, title, folder, private: own } = draft;
  const description = draft.agent?.role ?? draft.workflow?.goal ?? (draft.tool ? draft.tool.purpose || draft.tool.usage : draft.skill.scenario);
  return { id, type, title, folder, private: own, inherited, description, version, files, draft,
    dependencies: dependencies(draft), missing: [], fileNames: files.map(item => item.path), path: [folder,title].filter(Boolean).join("/") };
}

async function readNative(files: WorkspaceFiles, dir: string, type: Exclude<PackageType,"skill">) {
  const items = [];
  const contents = [];
  for (const name of names[type]) {
    const data = await files.bytes(dir + "/" + name);
    if (!data) conflict(`缺少 ${name}`);
    items.push(fileInfo(name, name === "instructions.md" ? "角色指令" : "定义", data));
    contents.push(new TextDecoder("utf-8", { fatal: true }).decode(data));
  }
  const { title, ...fields } = z.object({ title: z.string().max(200) }).passthrough().parse(parse(contents[0], { maxAliasCount: 0 }));
  const config = type === "agent" ? { ...fields, instructions: contents[1] } : fields;
  return { items, title, config };
}

type Mode = "verify" | "catalog" | "read";

async function inspectPart(files: WorkspaceFiles, dir:string, item:SkillFile, paths:Set<string>, mode:Mode) {
  if (!paths.delete(item.path)) return { path:item.path, actual:undefined };
  if (mode === "catalog") return;
  const actual = await files.describe(dir + "/" + item.path, item.path, item.purpose);
  if (item.digest !== actual.digest || item.size !== actual.size) return { path:item.path,actual };
}

// 目录只需清单。工具详情可解释缺件，安装、执行、上传与交付仍要严格验证。
async function attachments(files: WorkspaceFiles, dir: string, type: PackageType, list: SkillFile[], mode:Mode) {
  const paths = new Set(await files.packageFiles(dir));
  distinct([...names[type], ...list.map(item => item.path)]);
  for (const key of names[type]) paths.delete(key);
  const damaged = [];
  for (const item of list) {
    const failure = await inspectPart(files,dir,item,paths,mode);
    if (!failure) continue;
    if (mode === "verify" || type !== "tool") conflict(issue(failure));
    damaged.push(failure);
  }
  if (paths.size) conflict("发现未登记的组成文件，请核对");
  return damaged;
}

function issue({path,actual}:{path:string;actual?:SkillFile}) {
  return (actual ? "原件校验失败：" : "缺少组成文件：") + path;
}

function packageFields(type:PackageType,meta:z.infer<typeof metadata>,result:ResourceDetail){
  if(type!=="tool" && meta.abilityInfo)result.abilityInfo=meta.abilityInfo;
  if (type === "tool") {
    result.added = meta.added;
    result.note = meta.note;
    result.tool = result.draft!.tool;
    result.fileSize = meta.files[0]?.size;
  }
  const entries=executionFiles(type,meta.files);
  if(entries.length)result.executionFiles=entries;
  if (meta.directories) result.directories=meta.directories;
}

function executionFiles(type:PackageType,files:SkillFile[]){
  const purposes={agent:["Claude Code","Codex"],workflow:["Open Workflow"],skill:[],tool:[]};
  const names:string[]=purposes[type];
  return files.filter(file=>names.includes(file.purpose)).map(file=>file.path);
}

export async function readPackage(files: WorkspaceFiles, type: PackageType, id: string, mode:Mode = "verify"): Promise<ResourceDetail> {
  if (type === "skill") {
    const { files: items, version, inherited, directories, abilityInfo, ...draft } = await readSkill(files,id);
    return { ...detail({ ...draft, type, body: draft.body ?? "" }, items, version, inherited), directories, abilityInfo };
  }
  if ((await resultOf(files,id))?.type !== type) conflict("归档凭证不匹配");
  const meta = await files.json(pkgMeta(type,id), metadata);
  if (!meta) conflict("未找到资源元数据");
  const dir = await packagePath(files,pkgDir(type,id));
  const { items, config, title } = await readNative(files, dir, type);
  const source = await resolveSource(files, meta.source);
  const draft: DraftInput = { id, type, title, source, body: "", folder: meta.folder, private: meta.private,
    skill: emptySkill(), [type]: config };
  definitions(draft, meta.files);
  const damaged = await attachments(files, dir, type, meta.files,mode);
  const { hash, inherited } = await destination(files,draft);
  const version = sha256Hex(JSON.stringify([meta,items,hash,...damaged]));
  const result = detail(draft, [...items, ...meta.files], version, inherited);
  packageFields(type,meta,result);
  if (!damaged.length) return result;
  return { ...result, damaged, missing:damaged.map(issue) };
}

function changedAddress(previous:ResourceDetail | undefined, draft:DraftInput) {
  if (!previous?.tool || !draft.tool) return;
  if (previous.tool.url !== draft.tool.url) return cardAddress(draft.tool.url);
}

function sameName(item:ResourceDetail,draft:DraftInput,display?:ResourceDetail["abilityInfo"]){
  if(folded(item.folder)!==folded(draft.folder))return false;
  if(folded(item.title)===folded(draft.title))return true;
  return folded(item.abilityInfo?.title??item.title)===folded(display?.title??draft.title);
}

export async function checkName(files: WorkspaceFiles, draft: DraftInput, previous?:ResourceDetail, display=previous?.abilityInfo) {
  const type = packageType.parse(draft.type);
  const address = changedAddress(previous,draft);
  for (const id of await files.ids(`.solobase/${type}s`, ".json")) {
    if (id === draft.id) continue;
    const item = await readPackage(files, type, id, "catalog");
    if (sameName(item,draft,display)) {
      invalid("同一目录已有同名资料，请修改名称或目标目录", "title");
    }
    if (address && item.tool?.url && cardAddress(item.tool.url) === address) {
      invalid("工具网址已存在，请核对", "url");
    }
  }
}
