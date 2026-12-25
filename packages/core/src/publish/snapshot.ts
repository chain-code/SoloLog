import path from "node:path";
import { z } from "zod";
import type { LibraryKey } from "../contract/libraries.ts";
import type { PublicItem } from "../contract/publication.ts";
import { reference } from "../contract/resources.ts";
import { review } from "../site/review.ts";
import { entries, libraryOf, listed, project, statistics, type Entry } from "./projection.ts";
import { isPublic } from "../contract/visibility.ts";
import type { PublicArticle } from "../site/articles.ts";
import { siteInputs, type SiteBatch } from "../site/collection.ts";
import { addressKey } from "../site/routes.ts";
import { sha256Hex } from "../util/hash.ts";
import { registerPage, saveRoutes } from "../vault/publicRoutes.ts";
import { conflict, type WorkspaceFiles } from "../vault/workspace.ts";
import { approvedLinks, approvedResource, pictureKeys, pictures } from "./references.ts";
import { readSource, type Sources } from "../library/publication.ts";

export interface PublicSnapshot {
  batch:SiteBatch;
  assets:Record<string,string>;
  digest:string;
}

const digest = (...parts:unknown[]) => sha256Hex(JSON.stringify(parts));
const snapshotSchema = z.object({
  batch:z.object({articles:z.array(z.unknown()),skills:z.array(z.unknown()),resources:z.array(z.unknown()),
    links:z.array(z.unknown()),aliases:z.array(z.unknown())}).strict(),
  assets:z.record(z.string(),z.base64()),digest:z.string(),
}).strict();

export function validSnapshot(value:unknown):value is PublicSnapshot {
  if (!snapshotSchema.safeParse(value).success) return false;
  const {batch,assets,digest:expected} = value as PublicSnapshot;
  if (digest(batch,assets)!==expected) return false;
  try {
    siteInputs(batch);
    const names = new Set([...entries(batch).values()].flatMap(pictureKeys));
    return names.size===Object.keys(assets).length && [...names].every(name=>!!assets[name]);
  } catch { return false; }
}

function assertUsable(record:PublicSnapshot) {
  if (!validSnapshot(record)) conflict("上版记录损坏，请切换至全站更新");
}

export async function counts(files:WorkspaceFiles) {
  return statistics([...(await readSource(files)).all.values()]);
}

const summary = (item:Entry,route=item.route):PublicItem => ({library:libraryOf(item),title:item.title,route:addressKey(route)});

function permitted(item:Entry,source:Sources) {
  const current = source.all.get(item.id);
  if ((current?.type ?? source.deleted.get(item.id))!==item.type) conflict("请核对身份或缺失的原件 " + item.title);
  return current && isPublic(current);
}

function selection(source:Sources,selected:LibraryKey[],previous?:SiteBatch) {
  const chosen = new Map<string,Entry>();
  const updated = new Set<string>();
  const withdrawn:PublicItem[] = [];
  for (const item of source.allowed) {
    if (!selected.includes(libraryOf(item))) continue;
    chosen.set(item.id,project(item));
    updated.add(item.id);
  }
  if (previous) for (const item of entries(previous).values()) {
    if (permitted(item,source)) {
      if (!updated.has(item.id)) chosen.set(item.id,item);
    } else {
      withdrawn.push(summary(item));
      withdrawn.push(...oldAliases(item.id,previous).map(route=>summary(item,route)));
    }
  }
  return {chosen,updated,withdrawn};
}

function oldAliases(id:string,batch:SiteBatch) {
  return batch.aliases.filter(alias=>alias.target.id===id).map(alias=>alias.route);
}

function aliases(source:Sources,chosen:Map<string,Entry>,updated:Set<string>,previous?:SiteBatch) {
  const list:SiteBatch["aliases"][number][] = [];
  for (const item of chosen.values()) {
    const routes = updated.has(item.id) ? source.all.get(item.id)!.aliases :
      previous ? oldAliases(item.id,previous) : [];
    const old = updated.has(item.id) ? source.owners.get(item.id)?.routes ?? [] : [];
    for (const route of new Set([...routes,...old])) {
      if (addressKey(route)!==addressKey(item.route)) list.push({route,target:reference(item),approved:true});
    }
  }
  return list;
}

function claim(used:Map<string,string>,id:string,route:string) {
  const key = addressKey(route);
  if (used.has(key) && used.get(key)!==id) conflict("公开地址已有归属 " + route);
  used.set(key,id);
}

function ownership(source:Sources,batch:SiteBatch) {
  const used = new Map<string,string>();
  for (const [id,owner] of source.owners) for (const route of owner.routes) claim(used,id,route);
  for (const item of entries(batch).values()) {
    if (!item.route) continue;
    const {id,type,route} = item;
    const owner = source.owners.get(id) ?? {type,routes:[]};
    if (owner.type!==type) conflict("公开身份冲突 " + route);
    const names = oldAliases(id,batch);
    for (const name of [route,...names]) {
      claim(used,id,name);
      if (!owner.routes.includes(name)) owner.routes.push(name);
    }
    source.owners.set(id,owner);
  }
  return source.owners;
}

/** 本人确认后由部署任务调用。所有写入均经 vault，重复执行只补未登记的地址。 */
export async function rememberRoutes(files:WorkspaceFiles,record:PublicSnapshot) {
  const source = await readSource(files);
  const owners = ownership(source,record.batch);
  for (const page of record.batch.articles) {
    if (!page.id || !page.route) continue;
    const current = source.all.get(page.id);
    if (!current || !isPublic(current)) conflict("文章状态已变化 " + page.route);
    const name = current.route.slice(5);
    const location = page.section ? path.posix.join(name,"_index.md") : name+".md";
    await registerPage(files,page.id,location,current.version);
  }
  await saveRoutes(files,owners);
}

function hierarchy(docs:Entry[]) {
  const pages = docs.flatMap(item=>item.page ?? []);
  const sections = new Map(pages.filter(page=>page.section).map(page=>[page.route,page]));
  function section(route:string,title:string) {
    if (sections.has(route)) return;
    const page:PublicArticle = {route,title,body:"",section:true};
    pages.push(page);
    sections.set(route,page);
  }
  section("","首页");
  section("docs","知识库");
  for (const item of docs) {
    let parent = path.posix.dirname(item.route);
    while (parent.startsWith("docs/")) {
      section(parent,path.posix.basename(parent));
      parent = path.posix.dirname(parent);
    }
  }
  return pages;
}

function publicView(record:PublicSnapshot) {
  const files = siteInputs(record.batch);
  const hashes = new Map<string,string>();
  for (const item of entries(record.batch).values()) {
    const images = pictureKeys(item).map(key=>record.assets[key]);
    const file = item.page?.section ? (item.route ? item.route+"/" : "")+"_index.md" : item.route+".md";
    // 其他条目增删会改变相对序号，不代表本条内容变化。
    const text = files[file];
    const {sbRank:_rank,...front} = JSON.parse(text.split("\n",1)[0]);
    hashes.set(item.id,digest(front,text.slice(text.indexOf("\n")),images));
  }
  return {files,hashes};
}

function report(record:PublicSnapshot,updated:Set<string>,previous?:PublicSnapshot) {
  const items:PublicItem[] = [];
  const reused:PublicItem[] = [];
  const {files,hashes} = publicView(record);
  const old = previous && publicView(previous).hashes;
  for (const item of entries(record.batch).values()) {
    if (!listed(item)) continue;
    if (!updated.has(item.id)) reused.push(summary(item));
    else {
      const hash = old?.get(item.id);
      const change = !hash ? "added" : hash===hashes.get(item.id) ? "same" : "changed";
      items.push({...summary(item),change});
    }
  }
  return {files,items,reused};
}

function denied(source:Sources,withdrawn:PublicItem[]) {
  const tokens = new Set<string>();
  for (const item of [...source.all.values()].filter(item=>!isPublic(item))) {
    if (!item.route.includes("/")) continue;
    tokens.add(item.route);
    tokens.add(item.title);
    const url = item.excludedUrl;
    if (url) tokens.add(url);
    item.aliases.forEach(route=>tokens.add(route));
  }
  for (const item of withdrawn) {
    if (!item.route.includes("/")) continue;
    tokens.add(item.route);
    tokens.add(item.title);
  }
  for (const item of source.allowed) tokens.delete(item.title);
  return [...tokens];
}

function checkInputs(inputs:Record<string,string>,source:Sources,withdrawn:PublicItem[]) {
  const forbidden = denied(source,withdrawn);
  for (const [name,text] of Object.entries(inputs)) review(name,text,forbidden);
  return forbidden;
}

export async function snapshot(files:WorkspaceFiles,selected:LibraryKey[],previous?:PublicSnapshot) {
  if (previous!==undefined) assertUsable(previous);
  const source = await readSource(files);
  const {chosen,updated,withdrawn} = selection(source,selected,previous?.batch);
  const visible = [...chosen.values()];
  const docs = visible.filter(item=>item.page);
  const {assets,versions} = await pictures(files,docs,source,selected.includes("docs") ? undefined : previous?.assets);
  const links = approvedLinks(chosen,source,updated,previous?.batch);
  const batch:SiteBatch = {
    articles:hierarchy(docs),skills:visible.flatMap(item=>item.skill ?? []),
    resources:visible.flatMap(item=>approvedResource(item,chosen,links)),links,
    aliases:aliases(source,chosen,updated,previous?.batch),
  };
  const owners = ownership(source,batch);
  const record = {batch,assets,digest:digest(batch,assets)};
  const {files:inputs,items,reused} = report(record,updated,previous);
  const forbidden = checkInputs(inputs,source,withdrawn);
  const all = [...source.all.values()];
  const facts = all.map(({id,version,private:own,inherited})=>[id,version,own,inherited]);
  const fingerprint = digest(facts,versions,[...owners].sort(),record.digest,selected,previous?.digest);
  return {record,items,reused,withdrawn,counts:statistics(all),fingerprint,forbidden};
}
