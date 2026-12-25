import { randomUUID } from "node:crypto";
import { aiFields, type AiMaterials, type AiReference, type AiRef, type AiTarget, type AiTurn } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import type { ResourceDetail } from "../contract/library.ts";
import type { Doc } from "../contract/vault.ts";
import type { Draft, DraftInput } from "../contract/workspace.ts";
import { extractSkill, type MaterialLibrary } from "../library/assistant.ts";
import { answerMarkdown } from "./conversations.ts";

export interface MaterialAccess {
  current():string;
  library:MaterialLibrary;
  draft(input:{ binding:string;id:string }): Promise<Draft>;
  read(path:string): Promise<Doc>;
  write(binding:string,path:string,body:string,version:string):Promise<{version:string}>;
}

export function checkBinding(access:MaterialAccess, binding:string):void {
  if (access.current() !== binding) throw new AppError("cancelled","资料仓库已切换，请重新选择");
}

interface Snapshot extends AiReference { text:string; path?:string; item?:ResourceDetail }
export interface Target extends AiTarget { path:string; title:string; original:string; item?:ResourceDetail }
export interface Materials {
  binding:string;
  references:AiReference[];
  texts:string[];
  target?:Target;
}

function ensureVersion(actual:string, expected:string):void {
  if (!actual || actual !== expected) throw new AppError("conflict","资料已变化，请重新核对版本");
}

async function article(access:MaterialAccess, ref:AiRef, path:string):Promise<Snapshot> {
  const doc = await access.read(path);
  ensureVersion(doc.version,ref.version);
  return { type:ref.type, id:ref.id, version:doc.version, title:doc.title, text:doc.body, path:doc.path };
}

function textOf(draft:DraftInput):string {
  return draft.type === "article" ? draft.body : JSON.stringify(draft[draft.type]);
}

function resourceText(item:ResourceDetail,preview?:string):string {
  if (!item.draft && !item.bookmark) throw new AppError("not_found","资料原件缺失，请重新选择");
  return preview ?? (item.draft ? textOf(item.draft) : JSON.stringify(item.bookmark));
}

async function read(access:MaterialAccess,binding:string,ref:AiRef):Promise<Snapshot> {
  const { type,id,version } = ref;
  checkBinding(access,binding);
  if (type === "draft") {
    const draft = await access.draft({ binding,id });
    ensureVersion(draft.version,version);
    return { type,id,version,title:draft.title || "未命名待办",text:textOf(draft) };
  }
  if (type === "article" && id.startsWith("path:")) return article(access,ref,id.slice(5));
  const item = await access.library.detail({ binding,ref:{type,id} });
  ensureVersion(item.version,version);
  if (type === "article") return article(access,ref,item.path);
  return { type,id,version,title:item.title,text:resourceText(item,ref.preview),item };
}

/** 只能从本人点名的标题读取。重名时必须显式选择，不取任意首项。 */
async function selected(access:MaterialAccess, input:AiMaterials, question:string):Promise<AiRef[]> {
  const refs = [...input.refs];
  const titles = [...new Set(Array.from(question.matchAll(/《([^《》\n]+)》/g),m => m[1].trim()))];
  if (!titles.length) return refs;
  const list = await access.library.list({ binding:input.binding });
  for (const title of titles) {
    const rows = list.filter(row => row.title === title);
    if (!rows.length || rows.some(row => refs.some(ref => ref.type === row.type && ref.id === row.id))) continue;
    if (rows.length !== 1) throw new AppError("bad_request","《" + title + "》有多份同名资料，请添加指定资料");
    const { type,id,version } = rows[0];
    refs.push({ type,id,version });
  }
  return refs;
}

export function configField(draft:DraftInput,field:string):{ parent:object; key:string } {
  const segments = field.split(".");
  const key = segments.pop()!;
  let parent:object = draft.type === "article" ? draft : draft[draft.type]!;
  for (const segment of segments) parent = Reflect.get(parent,segment);
  return { parent,key };
}

function originalField(row:Snapshot,field:string):string {
  if (row.type === "article") return row.text;
  if (row.item?.bookmark) return row.item.bookmark.note;
  const { parent,key } = configField(row.item!.draft!,field);
  return Reflect.get(parent,key);
}

async function forEditing(access:MaterialAccess,binding:string,target:AiTarget):Promise<Target> {
  const row = await read(access,binding,target);
  if (!aiFields(target.type,row.item?.draft).some(option => option.key === target.field)) {
    throw new AppError("bad_request","请明确选择可修改的文字字段，其他操作须到对应入口核对影响");
  }
  return { ...target, path:row.path ?? "", title:row.title, original:originalField(row,target.field), item:row.item };
}

/** 在开始流之前取得各对象和基线，任一失败不发请求。 */
export async function collect(access:MaterialAccess,input:AiMaterials,question:string): Promise<Materials> {
  const { binding } = input;
  checkBinding(access,binding);
  const references:AiReference[] = [];
  const texts:string[] = [];
  for (const ref of await selected(access,input,question)) {
    const { type,id,title,version,text,path } = await read(access,binding,ref);
    references.push({ type,id,version,title });
    texts.push(JSON.stringify({ type,title,path,text }));
  }
  const target = input.target ? await forEditing(access,binding,input.target) : undefined;
  if (texts.join("").length + (target?.original.length ?? 0) > 60_000) {
    throw new AppError("bad_request","引用与修改目标超过 6 万字，请减少资料后重试");
  }
  checkBinding(access,binding);
  return { binding,references,texts,target };
}

export function skillFrom(turn:AiTurn): DraftInput {
  const title = (turn.question || turn.quote?.text || "问答摘录").slice(0,200);
  const body = answerMarkdown(turn);
  const skill = extractSkill(title,body);
  if (!skill.steps.length) skill.steps = body.split(/\n+/).filter(line => line.trim());
  return { id:randomUUID(), type:"skill", folder:"", private:true, title, body:"",skill,answer:true };
}
