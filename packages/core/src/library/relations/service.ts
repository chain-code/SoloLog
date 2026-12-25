import { randomUUID } from "node:crypto";
import path from "node:path";
import MarkdownIt from "markdown-it";
import pLimit from "p-limit";
import { z } from "zod";
import type { ResourceDetail, Relation } from "../../contract/library.ts";
import { resourceRoute } from "../../contract/publicRoutes.ts";
import { reference, resourceKey, resourceRef, same, type ResourceRef } from "../../contract/resources.ts";
import { resources } from "../resources.ts";
import { sha256Hex } from "../../util/hash.ts";
import { readDoc } from "../../vault/docs.ts";
import { inspectFormat } from "../../vault/format.ts";
import { registerSource } from "../../vault/identities.ts";
import { conflict, invalid, type WorkspaceFiles } from "../../vault/workspace.ts";

const manual = z.object({ from: resourceRef, to: resourceRef, reason: z.string().trim().min(1) }).strict();
const key = (id: string) => `.solobase/links/${z.uuid().parse(id)}.json`;
const parser = new MarkdownIt();
interface Edge {
  from: ResourceRef;
  to: ResourceRef;
  kind: Relation["kind"];
  id?: string;
  reason?: string;
}

export async function manualEdges(files: WorkspaceFiles): Promise<Edge[]> {
  const edges: Edge[] = [];
  for (const id of await files.ids(".solobase/links",".json")) {
    const item = await files.json(key(id),manual);
    if (!item || !z.uuid().safeParse(item.from.id).success || !z.uuid().safeParse(item.to.id).success) conflict("手工关联缺少有效身份");
    edges.push({ id, kind: "manual", ...item });
  }
  return edges;
}

export function localPath(url: string, source: string) {
  try {
    const link = decodeURIComponent(url);
    return link.startsWith("/") ? link.replace(/^\/(docs\/)?/,"") : path.posix.join(path.posix.dirname(source),link);
  } catch { return ""; }
}

function targets(body: string, source: string) {
  const result = new Set<string>();
  for (const block of parser.parse(body,{})) {
    for (const token of block.children ?? []) {
      const url = String(token.attrGet("href") ?? "").split(/[?#]/)[0];
      if (token.type !== "link_open" || !url || /^(?:\w+:|\/\/)/.test(url)) continue;
      result.add(localPath(url,source));
    }
  }
  return result;
}

function address(name: string) {
  return name.normalize("NFC").toLowerCase().replaceAll(" ","-");
}

/** 文章精确路径优先。不同资料的公开地址归一化后重名时，不推断引用目标。 */
function pathLookup(all: ResourceDetail[]) {
  const articles = new Map<string,ResourceRef>();
  const routes = new Map<string,ResourceRef | undefined>();
  for (const item of all) {
    if (item.type === "article") articles.set(item.path,item);
    else {
      const route = address(resourceRoute(item.type,item.folder,item.title));
      routes.set(route,routes.has(route) ? undefined : item);
    }
  }
  return (name:string) => {
    const article = articles.get(name);
    if (article || !/^(bookmarks|tools|skills|agents|workflows)\//.test(name)) return article;
    return routes.get(address(name.replace(/\/$/,"")));
  };
}

type ArticleLinks = Map<string, Set<string>>;
type Lookup = (ref: ResourceRef) => Relation[];

async function scan(files: WorkspaceFiles) {
  const links: ArticleLinks = new Map();
  const all = await resources(files,false,"catalog",(path,body) => links.set(path,targets(body,path)));
  return relationIndex(files,all,links);
}

/** LINK-01 只供桌面阅读。每次仍经仓库锁、绑定与恢复检查，监听不可靠时不缓存。 */
export function createRelationReader(version: () => number | undefined = () => undefined) {
  let cache: { stamp:string; lookup:Lookup } | undefined;
  return async (files: WorkspaceFiles, binding:string, ref:ResourceRef) => {
    let start = version();
    if (start === undefined) {
      cache = undefined;
      return (await scan(files))(ref);
    }
    // 收到迟到的写入通知时重读一次，持续变化时释放仓库锁。
    for (let attempt = 0; attempt < 2; attempt++) {
      const stamp = JSON.stringify([files.root,binding,(await inspectFormat(files.root)).sourceId,start]);
      const lookup = cache?.stamp === stamp ? cache.lookup : await scan(files);
      const current = version();
      if (current === start) {
        cache = { stamp,lookup };
        return lookup(ref);
      }
      if (current === undefined) break;
      start = current;
    }
    conflict("资料已变化，请重新读取关联");
  };
}

async function direct(files: WorkspaceFiles, resolve: ReturnType<typeof pathLookup>, item: ResourceDetail, links?: ArticleLinks) {
  const edges: Edge[] = item.dependencies.map(to => ({ from: item, to, kind: "dependency" }));
  const source = item.draft?.source;
  if (source?.id) edges.push({ from: item, to: { type: "article", id: source.id }, kind: "source" });
  if (item.type === "article") {
    const names = links?.get(item.path) ?? targets((await readDoc(files.root,item.path)).body,item.path);
    for (const name of names) {
      const to = resolve(name);
      if (to) edges.push({ from: item,to,kind: "body" });
    }
  }
  return edges;
}

export async function relations(files: WorkspaceFiles, all: ResourceDetail[], item: ResourceDetail) {
  return (await relationIndex(files,all))(item);
}

/** 同一批目录影响复用正文、执行依赖和手工边，不为每个条目重读全库。 */
export async function relationIndex(files: WorkspaceFiles, all: ResourceDetail[], links?: ArticleLinks) {
  const edges = await manualEdges(files);
  const limit = pLimit(16);
  const resolve = pathLookup(all);
  const groups = await Promise.all(all.map(r => limit(() => direct(files,resolve,r,links))));
  return reader(byIdentity(all,[...edges,...groups.flat()]));
}


function describe(item?: ResourceDetail) {
  if (!item) return { title:"关联已失效",path:"",missing:true };
  return { title:item.title,path:item.path,missing:!item.version };
}

function byIdentity(all: ResourceDetail[], edges: Edge[]) {
  const items = new Map(all.map(item => [resourceKey(item),item]));
  const rows = new Map<string,Relation[]>();
  for (const item of all) {
    if (!item.version) continue;
    const list: Relation[] = [];
    rows.set(resourceKey(item),list);
    if (item.type === "article") rows.set("article:path:" + item.path,list);
  }
  function append({ from,to,id,kind,reason }: Edge, incoming: boolean) {
    const target = reference(incoming ? from : to);
    const other = items.get(resourceKey(target));
    rows.get(resourceKey(incoming ? to : from))?.push({ kind,id,reason,incoming,target,...describe(other) });
  }
  for (const edge of edges) {
    if (!same(edge.from,edge.to)) append(edge,false);
    append(edge,true);
  }
  return rows;
}

/** 常驻映射只包含关联展示字段，不保留正文、原件或本次事务句柄。 */
function reader(rows: Map<string,Relation[]>): Lookup {
  return ref => {
    const list = rows.get(resourceKey(ref));
    if (!list) conflict("资料已失效或原件不完整，请重新选择");
    return structuredClone(list);
  };
}

async function stable(files: WorkspaceFiles, item: ResourceDetail): Promise<ResourceRef> {
  if (item.type !== "article" || !item.id.startsWith("path:")) return reference(item);
  const { id } = await registerSource(files,{ path: item.path, version: item.version });
  if (!id) conflict();
  return { id,type: "article" };
}

export async function link(files: WorkspaceFiles, a: ResourceDetail,b: ResourceDetail,reason: string) {
  if (same(a,b) || !reason.trim()) invalid("请另选资料并填写关联原因");
  const record = { from: await stable(files,a), to: await stable(files,b), reason };
  await files.create(key(randomUUID()),JSON.stringify(manual.parse(record)));
}

export async function unlink(files: WorkspaceFiles, item: ResourceDetail, id: string) {
  const edge = await files.json(key(id),manual);
  const data = await files.bytes(key(id));
  if (!edge || !data || (!same(edge.from,item) && !same(edge.to,item))) conflict("找不到当前条目的手工关联");
  await files.remove(key(id),sha256Hex(data));
}
