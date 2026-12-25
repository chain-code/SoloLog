import path from "node:path";
import pLimit from "p-limit";
import { bookmarks } from "./bookmarks/service.ts";
import type { ResourceDetail } from "../contract/library.ts";
import { packageType, resourceKey, same, type ResourceRef } from "../contract/resources.ts";
import type { TreeNode } from "../contract/vault.ts";
import { readPackage } from "./catalog/packages.ts";
import { readDoc } from "../vault/docs.ts";
import { inspectFormat } from "../vault/format.ts";
import { articleLocation } from "../vault/identities.ts";
import { buildTree } from "../vault/tree.ts";
import { conflict, type WorkspaceFiles } from "../vault/workspace.ts";

export { resourceSummary as summary } from "../contract/library.ts";

function flatten(nodes: TreeNode[], inherited = false): { path: string; inherited: boolean }[] {
  return nodes.flatMap(node => node.type === "article" && node.path ? [{ path: node.path, inherited }] :
    flatten(node.children ?? [],inherited || !!node.private));
}

async function articleIds(files: WorkspaceFiles) {
  const ids = new Map<string,string>();
  for (const id of await files.ids(".solobase/articles",".json")) {
    const key = await articleLocation(files,id);
    if (key && ids.has(key)) conflict("同一篇文章有多个身份，请核对");
    if (key) ids.set(key,id);
  }
  return ids;
}

type ArticleVisitor = (path: string, body: string) => void;

async function articles(files: WorkspaceFiles, active: boolean, visit?: ArticleVisitor) {
  const ids = active ? await articleIds(files) : new Map<string,string>();
  const limit = pLimit(16);
  const nodes = flatten(await buildTree(path.join(files.root,"docs")));
  return Promise.all(nodes.map(entry => limit(async (): Promise<ResourceDetail> => {
    const doc = await readDoc(files.root,entry.path);
    visit?.(doc.path,doc.body);
    const folder = path.posix.dirname(doc.path);
    return { type: "article", id: ids.get(doc.path) ?? "path:" + doc.path, title: doc.title, path: doc.path,
      folder: folder === "." ? "" : folder, private: doc.props.private, inherited: entry.inherited, version: doc.version,
      description: doc.body.trim().slice(0,200), fileNames: [path.posix.basename(doc.path)], files: [], missing: [], dependencies: [] };
  })));
}

function readMode(ref: ResourceRef, strict: boolean, browse?: ResourceRef | "catalog") {
  if (strict || !browse) return "verify";
  return browse !== "catalog" && same(browse,ref) ? "read" : "catalog";
}

export async function resources(files: WorkspaceFiles, strict = false, browse?: ResourceRef | "catalog", visit?: ArticleVisitor) {
  const active = !!(await inspectFormat(files.root)).sourceId;
  const all = await articles(files,active,visit);
  if (!active) return all;
  all.push(...await bookmarks(files));
  for (const type of packageType.options) {
    for (const id of await files.ids(`.solobase/${type}s`,".json")) {
      try {
        const mode = readMode({type,id},strict,browse);
        all.push(await readPackage(files,type,id,mode));
      } catch (error) {
        if (strict) throw error;
        all.push({ type, id, title: id, path: id, description: "资料损坏，请核对原件", folder: "", private: true, inherited: false,
          version: "", fileNames: [], files: [], dependencies: [], missing: ["原件或定义异常"] });
      }
    }
  }
  checkDependencies(all);
  return all;
}

function checkDependencies(all: ResourceDetail[]) {
  const available = new Set(all.filter(item => item.version).map(resourceKey));
  for (const item of all) {
    for (const ref of item.dependencies) {
      if (!available.has(resourceKey(ref))) item.missing.push(`${ref.type} · ${ref.id}`);
    }
  }
}

export function findItem(all: ResourceDetail[], ref: ResourceRef, version?: string): ResourceDetail {
  const item = all.find(r => same(r,ref) || (r.type === "article" && ref.type === "article" && ref.id === "path:" + r.path));
  if (!item?.version) conflict("资料已失效或原件不完整，请重新选择");
  if (version !== undefined && version !== item.version) conflict();
  return item;
}
