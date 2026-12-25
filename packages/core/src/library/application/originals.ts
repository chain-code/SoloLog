import { isDeepStrictEqual } from "node:util";
import type { ResourceDetail } from "../../contract/library.ts";
import type { ProjectAsset, ProjectOriginal } from "../../contract/projects.ts";
import type { PackageType, ResourceRef } from "../../contract/resources.ts";
import { draftSchema, type DraftInput } from "../../contract/workspace.ts";
import { comparison, type History } from "../history/service.ts";
import { archiveReceipts, toolAdditions, replacePackage, source } from "./changes.ts";
import { checkName, folded, nativeFile, packagePlan, readPackage } from "../catalog/packages.ts";
import { installedEntry } from "../catalog/installedEntry.ts";
type Lookup = (type:PackageType, path:string) => string | undefined;
import { sha256Hex } from "../../util/hash.ts";
import { capture } from "../snapshots.ts";
import { propose } from "./maintenance.ts";
import { proposedId } from "../../vault/publicRoutes.ts";
import { commit } from "../../vault/transaction.ts";
import { conflict, type WorkspaceFiles } from "../../vault/workspace.ts";

function key(item:{type:string;title:string}) {
  return `${item.type}/${folded(item.title)}`;
}

// 只看本次出现的库。未选择的同名资料不能成为自动覆盖目标。
async function catalog(files:WorkspaceFiles,types:Set<PackageType>) {
  const matches = new Map<string,ResourceDetail[]>();
  const byId = new Map<string,ResourceDetail>();
  for (const type of types) {
    for (const id of await files.ids(".solobase/"+type+"s",".json")) {
      const detail = await readPackage(files,type,id,"catalog").catch(()=>undefined);
      if (!detail) continue;
      byId.set(id,detail);
      const name = key(detail);
      const group = matches.get(name);
      if (group) group.push(detail);
      else matches.set(name,[detail]);
    }
  }
  function candidates(id:string,item:ProjectOriginal) {
    const known = byId.get(id);
    if (known) return [known];
    return matches.get(key(item)) ?? [];
  }
  return {candidates,byId};
}

function attachmentName(type:PackageType,path:string) {
  return nativeFile(type,path) ? "original/"+path : path;
}

function sameContents(item:ProjectOriginal,stored:ResourceDetail) {
  if (stored.damaged) return false;
  const original = stored.files.filter(f=>item.type==="skill" || !nativeFile(item.type,f.path));
  if (original.length!==item.files.length) return false;
  return item.files.every(file=>{
    const path = item.type==="skill" ? file.path : attachmentName(item.type,file.path);
    return original.some(f=>f.path===path && f.digest===file.digest);
  });
}

function status(match:ResourceDetail,changed=false):NonNullable<ProjectAsset["library"]> {
  return {id:match.id,version:match.version,state:changed ? "diff" : "in"};
}

// 旧安装入口名为 sb-<id>。按同一适配规则核对，附件仍逐项按相对名与摘要比较。
function installedMatches(item:ProjectOriginal,stored:ResourceDetail) {
  if (item.type==="skill") {
    const paths = stored.files.slice(1).map(f=>f.path);
    const digest = sha256Hex(installedEntry(stored,item.id.split("/").at(-2)!,paths));
    return sameContents(item,{...stored,files:[{...stored.files[0],digest},...stored.files.slice(1)]});
  }
  const source = stored.draft!.agent!;
  const agent = item.draft.agent!;
  return source.role.trim()===agent.role && source.instructions.trim()===agent.instructions;
}

function installedSource(item:ProjectOriginal,installed:Lookup,byId:Map<string,ResourceDetail>) {
  const id = installed(item.type,item.id);
  if (!id) return;
  const stored = byId.get(id);
  if (!stored) return;
  item.title=stored.title;
  item.installedCopy=true;
  item.library=status(stored,!installedMatches(item,stored));
  return stored;
}

// 资料删除后旧身份保留在历史中，再次收录应另建身份。
function availableId(projectId:string,item:ProjectOriginal,deleted:Set<string>) {
  let id = proposedId(projectId,item.id,item.type);
  while (deleted.has(id)) id = proposedId(projectId,item.id,id);
  return id;
}

export async function locate(files:WorkspaceFiles,items:ProjectOriginal[],installed:Lookup,
  projectId:string,identities:Map<string,string>) {
  const {candidates,byId} = await catalog(files,new Set(items.map(item=>item.type)));
  const deleted = new Set(await files.ids(".solobase/deleted",".json"));
  const ambiguous = new Set<string>();
  for (const item of items) {
    const origin = installedSource(item,installed,byId);
    if (origin) {
      identities.set(item.draft.id,origin.id);
      continue;
    }
    const id = availableId(projectId,item,deleted);
    const found = candidates(id,item);
    if (found.length===1) item.library=status(found[0],!sameContents(item,found[0]));
    if (found.length>1) ambiguous.add(item.id);
    identities.set(item.draft.id,item.library?.id ?? id);
  }
  for (const item of items) checkDefinition(item,byId,identities);
  return ambiguous;
}

// 未收录的依赖只预留身份；随后单独收录时可接上。项目目录、入口、客户端不进资料元数据。
function definition(item:ProjectOriginal,identities:Map<string,string>,saved?:ResourceDetail) {
  const resolve = (ref:ResourceRef) => ({type:ref.type,id:identities.get(ref.id)!});
  const draft = draftSchema.parse({...item.draft,id:identities.get(item.draft.id)});
  if (saved) keepMetadata(draft,saved,item);
  if (draft.agent) draft.agent.dependencies=draft.agent.dependencies.map(resolve);
  for (const step of draft.workflow?.steps ?? []) {
    if (step.executor) step.executor=resolve(step.executor);
  }
  return draft;
}

function keepMetadata(draft:DraftInput,saved:ResourceDetail,item:ProjectOriginal) {
  draft.folder=saved.folder;
  draft.private=saved.private;
  draft.source=saved.draft!.source;
  if (!item.installedCopy) return;
  draft.title=item.title;
  if (draft.body) draft.body=installedEntry(item,item.title,[]);
}

function checkDefinition(item:ProjectOriginal,byId:Map<string,ResourceDetail>,identities:Map<string,string>) {
  if (!item.library || item.type==="skill" || item.installedCopy) return;
  const saved = byId.get(item.library.id)!;
  const draft = definition(item,identities,saved);
  const equal = isDeepStrictEqual(draft[item.type],saved.draft![item.type]);
  item.library=status(saved,!equal || !sameContents(item,saved));
}

function metadata(draft:DraftInput,saved?:ResourceDetail,info?:ResourceDetail["abilityInfo"]) {
  if (draft.type==="tool") return {added:saved?.added ?? Date.now(),note:saved?.note};
  return {original:draft.type==="skill" && draft.body?draft.title:undefined, abilityInfo:saved?.abilityInfo??info};
}

function plan(item:ProjectOriginal,draft:DraftInput,parts:Map<string,Buffer>,saved?:ResourceDetail,info?:ResourceDetail["abilityInfo"]) {
  const extras = item.files.slice(item.type==="skill" ? 1 : 0);
  const infos = extras.map(f=>({...f,path:attachmentName(item.type,f.path)}));
  const additions = infos.map((file,i)=>({key:file.path,data:parts.get(extras[i].path)!}));
  return packagePlan(draft,infos,additions,metadata(draft,saved,info));
}

async function current(files:WorkspaceFiles,item:ProjectOriginal) {
  if (!item.library) return;
  const saved = await readPackage(files,item.type,item.library.id);
  if (saved.version!==item.library.version) conflict("库中版本已变化，请刷新后重新核对");
  return saved;
}

export interface Selection {
  abilityInfo?:ResourceDetail["abilityInfo"];
  binding:string;
  item:ProjectOriginal;
  identities:Map<string,string>;
  parts:Map<string,Buffer>;
  verify():Promise<void>;
}

async function prepare(files:WorkspaceFiles,selection:Selection) {
  const {item,identities,parts} = selection;
  const saved = await current(files,item);
  const draft = definition(item,identities,saved);
  await checkName(files,draft,saved,selection.abilityInfo??saved?.abilityInfo);
  const additions = plan(item,draft,parts,saved,selection.abilityInfo);
  return {saved,draft,additions};
}

async function changes(files:WorkspaceFiles,selection:Selection) {
  const {saved,additions} = await prepare(files,selection);
  if (!saved) conflict("请刷新项目清单");
  const before = await capture(files,saved);
  if (selection.item.installedCopy && selection.item.draft.agent) {
    const draft = structuredClone(saved.draft!);
    const {role,instructions} = selection.item.draft.agent;
    Object.assign(draft.agent!,{role,instructions});
    const ref = {type:saved.type,id:saved.id};
    const data = await propose(files,saved,{binding:selection.binding,ref,version:saved.version,draft},before);
    return {before,data};
  }
  const data = new Map(additions.map(({key,data})=>[key,Buffer.from(data)] as const));
  return {before,data};
}

export async function compareAsset(files:WorkspaceFiles,selection:Selection) {
  const {before,data} = await changes(files,selection);
  return comparison(before,{item:before.item,data}).filter(f=>f.before?.digest!==f.after?.digest);
}

export async function storeAsset(files:WorkspaceFiles,journal:string,selection:Selection,history:History) {
  const {item} = selection;
  if (item.library?.state==="in") {
    await current(files,item);
    return item.library;
  }
  const sourceId = await source(files);
  if (item.library) {
    const {before,data} = await changes(files,selection);
    await selection.verify();
    await replacePackage(files,journal,sourceId,before,data,history);
    return status(await readPackage(files,item.type,before.item.id));
  }
  const {draft,additions} = await prepare(files,selection);
  const entries = item.type==="tool" ? await toolAdditions(files,additions) : additions;
  entries.push(...archiveReceipts(draft.id,item.version,item.type));
  await selection.verify();
  await commit(files,journal,sourceId,draft.id,entries,[]);
  return status(await readPackage(files,item.type,draft.id));
}
