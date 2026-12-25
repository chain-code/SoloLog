import { ABILITY_TYPES } from "../../contract/libraries.ts";
import { createAbility } from "./abilityFiles.ts";
import { replacePackage, source, type RememberChange } from "./changes.ts";
import { alignLocations, bookmarkIds, packagePath } from "../../vault/locations.ts";
import { randomUUID } from "node:crypto";
import { bookmarks, collect, duplicateOf, importCandidates, newBookmark, readBookmark, repositoryCards } from "../bookmarks/service.ts";

import { type Bookmark, reference, type ResourceSummary } from "../../contract/resources.ts";
import { restoreBody } from "./restore.ts";
import { comparison, History, textContent } from "../history/service.ts";
import { readPackage } from "../catalog/packages.ts";
import type { WorkspaceAccess } from "../../vault/access.ts";
import { findItem, resources, summary } from "../resources.ts";
import { createRelationReader, link, relationIndex, unlink } from "../relations/service.ts";
import type { VaultContext } from "../../vault/docs.ts";
import { inspectFormat } from "../../vault/format.ts";
import { stageReceipt } from "../../vault/captureRecords.ts";
import { revise } from "../../vault/revision.ts";
import { conflict, invalid, type WorkspaceFiles } from "../../vault/workspace.ts";
import { capture, paths } from "../snapshots.ts";
import { propose, removal } from "./maintenance.ts";
import { createFolder, resourceFolders } from "./folders.ts";
import { changeFolder, folderImpact, type ImpactReader } from "./folderChanges.ts";
import type { CommandArgs } from "../../contract/commands.ts";
import {
  abilityFileNames,
  type ResourceDetail,
  type ResourceFolder,
  type Relation,
  type RemovalImpact,
  type FolderImpact,
  type BookmarkCandidate,
  type Comparison,
  type VersionEntry,
} from "../../contract/library.ts";

interface Results {
  list: ResourceSummary[];
  folders: ResourceFolder[];
  createFolder: void;
  createAbility: ResourceDetail;
  searchAbilityFiles: {id:string;path:string}[];
  folderImpact: FolderImpact;
  changeFolder: { folder:string };
  detail: ResourceDetail;
  file: { text?: string };
  update: ResourceDetail;
  visibility: ResourceDetail;
  impact: RemovalImpact;
  remove: void;
  undoAbility: void;
  bookmark: ResourceDetail & { duplicate: boolean };
  refresh: ResourceDetail;
  imports: BookmarkCandidate[];
  links: Relation[];
  link: void;
  unlink: void;
  history: VersionEntry[];
  compare: Comparison;
  release: void;
  restore: ResourceDetail;
}

export type Library = { [K in keyof Results]: (input: CommandArgs<`library.${K}`>) => Promise<Results[K]> };
type Current = CommandArgs<"library.impact">;
type Change = CommandArgs<"library.update">;
type Options = { cards?: ReturnType<typeof repositoryCards> };
type Approval = { current: Current; removal?: string; restore?: string; dependencies?: string };

function dependencies(all: ResourceDetail[], desired: ResourceDetail) {
  return JSON.stringify(desired.dependencies.map(ref =>
    all.find(item => item.type === ref.type && item.id === ref.id)?.version ?? null));
}

type Installations = (sourceId:string, ref:ResourceDetail) => Promise<string[]>;
type Published = (sourceId:string,ref:ResourceDetail) => Promise<boolean | undefined>;
function impactReader(installed:Installations,published:Published): ImpactReader {
  return async (files,all) => {
    const lookup = await relationIndex(files,all);
    const id = await source(files);
    return async item => {
      const links = lookup(item);
      return { links, blocked: links.some(r => r.incoming && r.kind === "dependency"), public: await published(id,item) ?? null,
        installations: await installed(id,item) };
    };
  };
}

function isCard(ref:Current["ref"]): ref is {type:"tool"|"bookmark";id:string} {
  return ref.type === "bookmark" || ref.type === "tool";
}

/** RES-01、RES-07 卡片没有执行依赖，只查所属库的身份目录与所选原件。 */
async function readDetail(files: WorkspaceFiles, ref: CommandArgs<"library.detail">["ref"]) {
  if (!isCard(ref)) return findItem(await resources(files,false,ref),ref);
  const unavailable = () => conflict("资料已失效或原件不完整，请重新选择");
  if (!(await inspectFormat(files.root)).sourceId) unavailable();
  const ids = ref.type === "bookmark" ? await bookmarkIds(files) : await files.ids(".solobase/tools",".json");
  if (!ids.includes(ref.id)) unavailable();
  if (ref.type === "bookmark") return readBookmark(files,ref.id);
  return readPackage(files,"tool",ref.id,"read").catch(unavailable);
}

async function readFile(files: WorkspaceFiles, input: CommandArgs<"library.file">) {
  const item = findItem(await resources(files,false,input.ref),input.ref,input.version);
  const part = item.files.find(f => f.path === input.path);
  if (!part) invalid("没有这个组成文件");
  const bytes = await files.verified(await packagePath(files,paths(item)[1]) + "/" + part.path,part);
  return { text:textContent(part.path,bytes) };
}

async function searchAbilityFiles(files:WorkspaceFiles,keyword:string){
  const term=keyword.trim().toLowerCase();
  const matches:{id:string;path:string}[]=[];
  if(!term)return matches;
  for(const item of await resources(files,false,"catalog")){
    if(!ABILITY_TYPES.some(type=>type===item.type))continue;
    const dir=paths(item)[1];
    const visible=new Set(abilityFileNames(item));
    for(const part of item.files){
      if(!visible.has(part.path))continue;
      const bytes=await files.verified(dir+"/"+part.path,part);
      if(textContent(part.path,bytes)?.toLowerCase().includes(term))matches.push({id:item.id,path:part.path});
    }
  }
  return matches;
}

function approvalStore() {
  const plans = new Map<string,Approval>();
  return {
    save(plan: Approval) {
      const token = randomUUID();
      plans.set(token,plan);
      setTimeout(() => plans.delete(token), 10 * 60_000).unref();
      return token;
    },
    release({binding,token}: CommandArgs<"library.release">) {
      if (plans.get(token)?.current.binding === binding) plans.delete(token);
    },
    take(input: CommandArgs<"library.remove">) {
      const plan = plans.get(input.token);
      plans.delete(input.token);
      if (!input.confirmed || plan?.current.binding !== input.binding) conflict("请重新核对影响并确认");
      return plan;
    },
  };
}

async function restoreCopy(versions: History, files: WorkspaceFiles, item: ResourceDetail, all:ResourceDetail[], approval?: Approval) {
  if (!approval?.restore) return;
  const restore = await versions.selected(files,item,approval.restore);
  if (approval.dependencies !== dependencies(all,restore.item)) conflict("依赖已变化，请重新核对还原范围");
  return restore;
}

async function editTargets(files:WorkspaceFiles, input:Change, approval?:Approval) {
  // 还原需要复查依赖。普通卡片编辑的跨项校验由 propose 在对应库内完成。
  const card = !approval && isCard(input.ref) ? input.ref : undefined;
  const all = card ? [await readDetail(files,card)] : await resources(files,false,input.ref);
  return {card,all};
}

// CAP-01 只在当前资料仓内短暂保留上一次移动或删除。撤销复核同类目录和版本，再按原事务逐文件核对。
async function abilityState(files:WorkspaceFiles,type:string){
  const rows=(await resources(files,false,"catalog")).filter(row=>row.type===type);
  const folders=(await resourceFolders(files)).filter(row=>row.type===type);
  return JSON.stringify([await source(files),folders,rows.map(row=>[row.id,row.version])]);
}

function abilityUndo(access:WorkspaceAccess){
  let last:{binding:string;token:string;apply:(files:WorkspaceFiles,journal:string)=>Promise<void>}|undefined;
  let expiry:ReturnType<typeof setTimeout>|undefined;
  function remember(input:{binding:string;undoToken?:string},type:string):RememberChange|undefined{
    const {binding,undoToken:token}=input;
    if(!token||!ABILITY_TYPES.some(key=>key===type))return;
    return async(files,before,after)=>{
      clearTimeout(expiry);
      last=undefined;
      // 写入已经成功。若无法核对目录，就不允许逆向写入。
      const state=await abilityState(files,type).catch(()=>undefined);
      if(!state)return;
      last={binding,token,async apply(files,journal){
        if(await abilityState(files,type)!==state)conflict("目录或文件已变化，无法撤销");
        await revise(files,journal,await source(files),after,before);
      }};
      expiry=setTimeout(()=>{last=undefined;},10000);
      expiry.unref();
    };
  }
  function undo({binding,token}:CommandArgs<"library.undoAbility">){
    return access(binding,async(files,journal)=>{
      if(!last||last.binding!==binding||last.token!==token)conflict("这次操作已无法撤销");
      const change=last;
      last=undefined;
      clearTimeout(expiry);
      await change.apply(files,journal);
    });
  }
  return {remember,undo};
}

function writer(access: WorkspaceAccess, context: () => Promise<VaultContext>, versions: History, remember:ReturnType<typeof abilityUndo>["remember"]) {
  return function update(input: Change, approval?: Approval, bookmark?: Bookmark) {
    return access(input.binding,async (files,journal) => {
      const {card,all} = await editTargets(files,input,approval);
      const item = findItem(all,input.ref,input.version);
      const restore = await restoreCopy(versions,files,item,all,approval);
      const before = await capture(files,item);
      if (restore && item.type === "article") {
        await restoreBody(files,await context(),item,restore);
        versions.remember(files.root,before);
        return findItem(await resources(files,false,input.ref),input.ref);
      }
      const sourceId = await source(files);
      const change = restore ? { ...input, folder:item.folder,private:item.private } : input;
      const data = await propose(files,item,change,restore ?? before,bookmark);
      const edits = await replacePackage(files,journal,sourceId,before,data,versions,remember(input,item.type));
      if (card) {
        const detail = await readDetail(files,input.ref);
        files.onSaved?.({type:card.type,id:card.id,version:detail.version},edits);
        return detail;
      }
      return findItem(await resources(files,false,input.ref),input.ref);
    });
  };
}

async function currentBookmark(files: WorkspaceFiles, input:Current) {
  await source(files);
  if (input.ref.type !== "bookmark") invalid("请选择 GitHub 仓库");
  const item = await readBookmark(files,input.ref.id);
  if (item.version !== input.version) conflict();
  return item.bookmark;
}

function addBookmark(access: WorkspaceAccess, cards: ReturnType<typeof repositoryCards>): Library["bookmark"] {
  return async input => {
    const card = newBookmark(input);
    const existing = await access(input.binding,async (files,journal) => {
      const sourceId = await source(files);
      if (card.kind === "link") return collect(files,journal,sourceId,card,input.folder,input.private);
      const found = duplicateOf(await bookmarks(files),card);
      if (found) return { ...found,duplicate:true };
    });
    if (existing) return existing;
    // 联网时释放写锁。取到快照后重新检查绑定、重复地址和远端仓库编号。
    const next = await cards.refresh(card,input.binding);
    return access(input.binding,async (files,journal) => {
      return collect(files,journal,await source(files),next,input.folder,input.private);
    });
  };
}

export function createLibrary(access: WorkspaceAccess, {cards=repositoryCards()}: Options, context: () => Promise<VaultContext>,
  versions: History, installed:Installations, published:Published = async () => undefined,
  relationVersion?: () => number | undefined): Library {
  const readRelations = createRelationReader(relationVersion);
  const plans = approvalStore();
  const {remember,undo}=abilityUndo(access);
  const update = writer(access,context,versions,remember);
  const inspect = impactReader(installed,published);
  return {
    list: input => access(input.binding,async files => (await resources(files,false,"catalog")).map(summary)),
    folders: input => access(input.binding, async files => (await inspectFormat(files.root)).sourceId ? resourceFolders(files) : []),
    createAbility: input => access(input.binding,(files,journal) => createAbility(files,journal,input)),
    createFolder: input => access(input.binding, async files => {
      await source(files);
      await createFolder(files,input);
    }),
    folderImpact: input => access(input.binding,files => folderImpact(files,input,inspect)),
    changeFolder: input => access(input.binding,async (files,journal) =>
      changeFolder(files,journal,await source(files),input,inspect,remember(input,input.type))),
    undoAbility:undo,
    detail: input => access(input.binding,files => readDetail(files,input.ref)),
    searchAbilityFiles: input => access(input.binding,files=>searchAbilityFiles(files,input.keyword)),
    file: input => access(input.binding,files => readFile(files,input)),
    imports: input => access(input.binding,importCandidates),
    bookmark: addBookmark(access,cards),
    async refresh(input) {
      const saved = await access(input.binding,files=>currentBookmark(files,input));
      const next = await cards.refresh(saved);
      return update(input,undefined,next);
    },
    update: input => update(input),
    visibility: input => update({ binding:input.binding, ref:input.ref, version:input.version, private:input.private,confirmPublic:true }),
    impact: input => access(input.binding,async files => {
      const all = await resources(files,true);
      const info = await (await inspect(files,all))(findItem(all,input.ref,input.version));
      return { ...info, token:plans.save({ current:input,removal:JSON.stringify(info) }) };
    }),
    remove: input => access(input.binding,async (files,journal) => {
      const { current,removal:expected } = plans.take(input);
      const all = await resources(files,true);
      const item = findItem(all,current.ref,current.version);
      const info = await (await inspect(files,all))(item);
      if (info.blocked || JSON.stringify(info) !== expected) conflict("依赖未解除或影响有变化，请重新核对");
      const before = await capture(files,item);
      const after = removal(item);
      await stageReceipt(files,item.id,"expired",before.data,after);
      await alignLocations(files,before.data,after);
      await revise(files,journal,await source(files),before.data,after);
      await remember(input,item.type)?.(files,before.data,after);
    }),
    links: input => access(input.binding,files => readRelations(files,input.binding,input.ref)),
    link: input => access(input.binding,async files => {
      await source(files);
      const all = await resources(files,false,"catalog");
      await link(files,findItem(all,input.ref),findItem(all,input.target),input.reason);
    }),
    unlink: input => access(input.binding,async files => {
      await source(files);
      await unlink(files,findItem(await resources(files,false,"catalog"),input.ref),input.id);
    }),
    history: input => access(input.binding,async files => versions.list(files,findItem(await resources(files,false,"catalog"),input.ref))),
    compare: input => access(input.binding,async files => {
      const all = await resources(files,false,input.ref);
      const item = findItem(all,input.ref,input.version);
      const before = await capture(files,item);
      const restore = await versions.selected(files,item,input.entry);
      const change = { binding:input.binding,ref:reference(item),version:item.version,folder:item.folder,private:item.private };
      const data = item.type === "article" ? restore.data : await propose(files,item,change,restore);
      const token = plans.save({ current:change,restore:input.entry,dependencies:dependencies(all,restore.item) });
      return { token,files:comparison(before,{ item,data }) };
    }),
    async release(input) { plans.release(input); },
    async restore(input) {
      const plan = plans.take(input);
      if (!plan.restore) conflict("请先核对还原范围");
      return update(plan.current,plan);
    },
  };
}
