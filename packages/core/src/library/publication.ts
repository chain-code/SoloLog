import path from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { LEGACY_BOOKMARKS_PATH } from "../contract/legacy.ts";
import { resourceRoute } from "../contract/publicRoutes.ts";
import { type AgentFields, type Bookmark, resourceType, type ResourceRef } from "../contract/resources.ts";
import type { DraftInput, SkillFile } from "../contract/workspace.ts";
import type { ResourceDetail } from "../contract/library.ts";
import { retired } from "./catalog/retired.ts";
import { verifyInventory } from "./application/inventory.ts";
import { resources } from "./resources.ts";
import { isPublic } from "../contract/visibility.ts";
import type { PublicArticle } from "../contract/article.ts";
import { versionOf } from "../util/hash.ts";
import { inspectFormat } from "../vault/format.ts";
import { readDocProps } from "../vault/frontMatter.ts";
import { splitFile } from "../vault/frontMatterEdit.ts";
import { articleKey } from "../vault/identities.ts";
import { proposedId, publicRoutes } from "../vault/publicRoutes.ts";
import { conflict, type WorkspaceFiles } from "../vault/workspace.ts";

type PublishedDefinition = Pick<DraftInput,"type"|"title"|"tool"|"workflow"|"skill"> & {
  agent?:Pick<AgentFields,"role"|"example">;
  descriptionOnly:boolean;
};

type PublishedDetail = Pick<ResourceDetail,"type"|"title"|"folder"|"added"|"dependencies"> & {
  files:Pick<SkillFile,"path"|"purpose">[];
  bookmark?:Omit<Bookmark,"note"|"repoId">;
  draft?:PublishedDefinition;
};

/** 只有用于核对撤下、版本和栏目计数的事实可以描述非公开条目。 */
export interface Source extends ResourceRef {
  title:string;
  route:string;
  version:string;
  private:boolean;
  inherited:boolean;
  aliases:string[];
  page?:PublicArticle;
  detail?:PublishedDetail;
  excludedUrl?:string;
  excludedSection?:boolean;
}

const identity = z.object({path:z.string(),version:z.string()});
async function identities(files:WorkspaceFiles) {
  const ids = new Map<string,string>();
  const deleted = new Map<string,string>();
  for (const id of await files.ids(".solobase/articles",".json")) {
    const value = await files.json(articleKey(id),identity);
    if (!value) conflict("缺少文章身份 " + id);
    if (value.path) ids.set(value.path,id);
    else deleted.set(id,"article");
  }
  for (const id of await files.ids(".solobase/deleted",".json")) {
    const item = await files.json(retired(id),z.object({type:resourceType}));
    if (!item) conflict("删除凭据缺失 " + id);
    deleted.set(id,item.type);
  }
  return { ids,deleted };
}

const header = z.object({
  draft:z.union([z.boolean(),z.string().regex(/^(true|false)$/i)]).optional(),
  aliases:z.array(z.string()).default([]),
  bookhidden:z.boolean().optional(),booksearchexclude:z.boolean().optional(),booktoc:z.boolean().optional(),
  cascade:z.object({draft:z.boolean().optional()}).optional(),
});
// 编辑可以容忍不完整的 YAML。交付时，同名字段（含大小写不同）和不明确的权限一律停止。
function decode(bytes:Buffer,key:string) {
  try {
    const {body,inner} = splitFile(new TextDecoder("utf8",{fatal:true}).decode(bytes));
    if (inner === null && /^(?:---|\+\+\+)\r?\n/.test(body)) throw new Error();
    const raw = inner ? z.record(z.string(),z.unknown()).parse(parse(inner,{maxAliasCount:0})) : {};
    const fields = Object.fromEntries(Object.entries(raw).map(([name,value])=>[name.toLowerCase(),value]));
    if (Object.keys(fields).length!==Object.keys(raw).length) throw new Error();
    const {aliases,bookhidden,booksearchexclude,booktoc,cascade} = header.parse(fields);
    const display = {bookHidden:bookhidden,bookSearchExclude:booksearchexclude,bookToc:booktoc};
    return {props:readDocProps(fields),special:fields.special===true,body,display,blockChildren:cascade?.draft,
      aliases:aliases.map(route => route.replace(/^\/|\/$/g,""))};
  } catch { return conflict("请核对编码、文章头和公开状态 " + key); }
}

async function article(files:WorkspaceFiles,key:string,sourceId:string,ids:Map<string,string>) {
  const bytes = await files.bytes(key);
  if (!bytes) conflict("缺少文章 " + key);
  const {props,special,body,aliases,display,blockChildren} = decode(bytes,key);
  const relative = key.slice(5);
  const section = /(?:^|\/)_index\.md$/i.test(key);
  const route = key.replace(/(?:^|\/)_index\.md$|\.md$/i,"");
  const version = versionOf(bytes);
  const id = route ? ids.get(relative) || proposedId(sourceId,relative,version) : proposedId(sourceId,"","");
  const title = props.title || (route === "docs" ? "知识库" : path.posix.basename(route) || "首页");
  const {weight,flat,collapse} = props;
  const page = {id,route,title,section,weight,flat,collapse,special,
    body:relative===LEGACY_BOOKMARKS_PATH ? "" : body,...display};
  return {id,type:"article" as const,title,route,version,private:props.private,page,aliases,blockChildren};
}

function approvedDefinition(draft:DraftInput):PublishedDefinition {
  const {type,title,skill,workflow,tool,agent} = draft;
  return {
    type,title,skill,workflow,tool,
    // 自定义 Skill 只标识“仅说明”，正文和完整角色定义均留在资料侧。
    descriptionOnly:type==="skill" && !!draft.body,
    agent:agent && {role:agent.role,example:agent.example},
  };
}

function publicBookmark({note:_note,repoId:_repo,...fields}:Bookmark) {
  return fields;
}

export function approvedDetail(item:ResourceDetail):PublishedDetail {
  const {type,title,folder,added,dependencies,files,bookmark,draft} = item;
  return {
    type,title,folder,added,dependencies,
    files:files.filter(file=>type!=="agent" || file.path!=="instructions.md")
      .map(({path,purpose})=>({path:path.split("/").at(-1)!,purpose})),
    bookmark:bookmark && publicBookmark(bookmark),
    draft:draft && approvedDefinition(draft),
  };
}

function asset(detail:ResourceDetail):Source {
  const {id,type,title,folder,version,inherited} = detail;
  const route = resourceRoute(type,folder,title);
  const facts = {id,type,title,route,version,inherited,private:detail.private,aliases:[]};
  return isPublic(facts) ? {...facts,detail:approvedDetail(detail)}
    : {...facts,excludedUrl:detail.draft?.tool?.url || detail.bookmark?.url};
}

export function hidden(route:string,roots:Set<string>) {
  const parts = route.split("/");
  parts.pop();
  while (parts.length) {
    if (roots.has(parts.join("/"))) return true;
    parts.pop();
  }
  return false;
}

/** 不使用桌面搜索缓存。即使是未选栏目，也要重读正式资源、祖先权限和身份。 */
async function documents(files:WorkspaceFiles,keys:string[],sourceId:string,ids:Map<string,string>) {
  const pages = [];
  const blocked = new Set<string>();
  for (const key of keys) {
    if (!/^(?:_index\.md|docs\/.+\.md)$/i.test(key) || /\/(?:AGENTS|CLAUDE)\.md$/i.test(key)) continue;
    const item = await article(files,key,sourceId,ids);
    pages.push(item);
    if ((item.private || item.blockChildren) && item.page.section) blocked.add(item.route);
  }
  const items:Source[] = pages.map(({page,...fields})=>{
    const facts = {...fields,inherited:hidden(fields.route,blocked)};
    return isPublic(facts) ? {...facts,page}
      : {...facts,excludedSection:page.section && !page.body.trim()};
  });
  return {items,blocked};
}

export async function readSource(files:WorkspaceFiles) {
  const keys = await verifyInventory(files);
  const {sourceId} = await inspectFormat(files.root);
  if (!sourceId) conflict("请先启用资料库");
  const {ids,deleted} = await identities(files);
  const {items,blocked} = await documents(files,keys,sourceId,ids);
  for (const detail of await resources(files,true)) {
    if (detail.type !== "article") items.push(asset(detail));
  }
  const all = new Map(items.map(item=>[item.id,item]));
  if (all.size !== items.length) conflict("资料身份重复");
  const allowed = items.filter(isPublic);
  const owners = await publicRoutes(files);
  return {all,allowed,deleted,owners,blocked};
}

export type Sources = Awaited<ReturnType<typeof readSource>>;
