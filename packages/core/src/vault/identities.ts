import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DraftInput } from "../contract/workspace.ts";
import { versionOf } from "../util/hash.ts";
import { revise } from "./revision.ts";
import { readDoc } from "./docs.ts";
import { stageReceipt } from "./captureRecords.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "./workspace.ts";

type Source = NonNullable<DraftInput["source"]>;
const identity = z.object({ path: z.string(), version: z.string() }).strict();
const directory = ".solobase/articles";
export const articleKey = (id: string) => `${directory}/${z.uuid().parse(id)}.json`;
export const claimsKey = (id: string) => `.solobase/claims/${z.uuid().parse(id)}`;
const attempt = z.object({ article: z.string().optional() });

function included(location: string, before: string) {
  return location === before || location.startsWith(before + "/");
}

/** 离线合并可能留下两个原始目标和一个胜出的映射。核对前，两个原始目标均保留只读。 */
async function protectMergedTargets(files: WorkspaceFiles, before: string) {
  for (const id of await files.ids(".solobase/claims")) {
    const folder = claimsKey(id);
    const claims = await files.ids(folder, ".json");
    if (claims.length < 2) continue;
    for (const name of claims) {
      const claim = await files.json(`${folder}/${name}.json`, attempt);
      if (claim?.article && included(claim.article, before)) conflict("待办存在多个归档目标，请先核对并保留双方");
    }
  }
}

export async function articleLocation(files: WorkspaceFiles, id: string): Promise<string> {
  const record = await files.json(articleKey(id), identity);
  if (!record?.path) return "";
  const bytes = await files.bytes("docs/" + relativeName(record.path));
  return bytes && versionOf(bytes) === record.version ? record.path : "";
}

export async function resolveSource(files: WorkspaceFiles, source?: Source): Promise<Source | undefined> {
  if (!source?.id) return undefined;
  return { ...source, path: await articleLocation(files, source.id) };
}

/** 预览不登记身份。只有本人保存成果时，才对原文版本创建稳定引用。 */
export async function registerSource(files: WorkspaceFiles, source: Source): Promise<Source> {
  const doc = await readDoc(files.root, relativeName(source.path));
  if (doc.kind !== "article") invalid("只能从文章提炼 Skill", "source");
  if (doc.version !== source.version) conflict("来源文章已变化，请重新预览");
  for (const id of await files.ids(directory, ".json")) {
    const record = await files.json(articleKey(id), identity);
    if (record?.path !== doc.path) continue;
    if (record.version !== doc.version) conflict("来源文章身份待核对");
    return { ...source, id };
  }
  const id = randomUUID();
  await files.create(articleKey(id), JSON.stringify({ path: doc.path, version: doc.version }));
  return { id, path: doc.path, version: doc.version };
}

async function matchingIdentities(files: WorkspaceFiles, before: string) {
  await protectMergedTargets(files, before);
  const matched = [];
  for (const id of await files.ids(directory, ".json")) {
    const item = await files.json(articleKey(id), identity);
    if (!item?.path || !included(item.path, before)) continue;
    const location = await articleLocation(files, id);
    if (location) matched.push({ id, location });
  }
  return matched;
}

/** L-11 上移一级时目录页回收。空串表示移到根，只有 undefined 表示整组删除。 */
export function relocatedPath(location: string, before: string, target?: string): string {
  if (target === undefined) return "";
  const suffix = location.slice(before.length);
  const parent = before.split("/").slice(0, -1).join("/");
  if (target === parent && suffix.toLowerCase() === "/_index.md") return "";
  return target ? target + suffix : suffix.slice(1);
}

/** 只迁移操作前已核实的引用，外部改动或删除后不能按标题重绑。 */
export async function trackedChange<T>(
  files: WorkspaceFiles, before: string, change: () => Promise<T>, next: (result: T) => string | undefined,
  transaction?: { journal:string; sourceId:string },
): Promise<T> {
  const matched = await matchingIdentities(files,before);
  const result = await change();
  const target = next(result);
  if (target === undefined && transaction) {
    await retireCaptures(files,transaction,matched);
    return result;
  }
  for (const { id, location } of matched) {
    const path = relocatedPath(location, before, target);
    const version = path ? (await readDoc(files.root, path)).version : "";
    await files.replace(articleKey(id), { path, version });
  }
  return result;
}

async function retireCaptures(files: WorkspaceFiles, tx: {journal:string;sourceId:string}, matched: {id:string}[]) {
  const before = new Map<string,Buffer>();
  const after = new Map<string,Buffer>();
  for (const {id} of matched) {
    const key = articleKey(id);
    const current = await files.bytes(key);
    if (!current) conflict("文章身份已失效，请核对");
    before.set(key,current);
    after.set(key,Buffer.from(JSON.stringify({path:"",version:""})));
    await stageReceipt(files,id,"expired",before,after);
  }
  await revise(files,tx.journal,tx.sourceId,before,after);
}
