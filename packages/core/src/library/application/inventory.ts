import { retired } from "../catalog/retired.ts";
import { locationKey, storedPath } from "../../vault/locations.ts";
import { z } from "zod";
import { bookmarkKey, bookmarks } from "../bookmarks/service.ts";
import { legacyMarker, legacyVersion } from "../bookmarks/legacy.ts";
import { packageType } from "../../contract/resources.ts";
import { manualEdges } from "../relations/service.ts";
import { inspectFormat, reservedNames } from "../../vault/format.ts";
import { articleKey, articleLocation, claimsKey } from "../../vault/identities.ts";
import { publicRoutes, routeKey } from "../../vault/publicRoutes.ts";
import { conflict, type WorkspaceFiles } from "../../vault/workspace.ts";
import { folded, pkgDir, pkgMeta, readPackage } from "../catalog/packages.ts";
import { verifyCaptures } from "../intake/receipts.ts";
import { mcpGovernance, mcpMarker } from "../../vault/captureRecords.ts";
import { draftKey, resultKey, resultOf, verifyResults } from "../catalog/records.ts";
import { attachmentKey, draftRecord } from "../intake/records.ts";

async function addDrafts(files: WorkspaceFiles, keys: Set<string>) {
  for (const id of await files.ids("inbox")) {
    const { record } = await draftRecord(files,id);
    keys.add(draftKey(id));
    for (const item of record.files) {
      const key = attachmentKey(id,item.path);
      await files.verified(key,item);
      keys.add(key);
    }
  }
}

async function addReceipts(files: WorkspaceFiles, keys: Set<string>) {
  await verifyResults(files);
  const names = new Set<string>();
  for (const id of await files.ids(".solobase/archive",".json")) {
    const result = await resultOf(files,id);
    if (!result) conflict("归档结果缺失");
    keys.add(resultKey(id));
    for (const name of await files.names(claimsKey(id))) keys.add(`${claimsKey(id)}/${name}`);
    if (result.type === "article" && !await files.bytes(articleKey(id))) conflict("缺少归档文章身份 " + id);
    if (result.type === "discarded" || result.type === "article") continue;
    await addPackage(files,id,result.type,keys,names);
  }
}

async function addPackage(files: WorkspaceFiles,id: string,type: z.infer<typeof packageType>,keys: Set<string>,names: Set<string>) {
    const removed = await files.json(retired(id),z.object({ type: packageType }).strict());
    if (removed?.type === type) {
      keys.add(retired(id));
      return;
    }
    const item = await readPackage(files,type,id);
    const name = JSON.stringify([item.type,folded(item.folder),folded(item.title)]);
    if (names.has(name)) conflict("同一目录有同名资料，请核对 " + item.path);
    names.add(name);
    keys.add(pkgMeta(type,id));
    const dir = type==="tool" ? await inventoryPath(files,keys,"tools",id) : pkgDir(type,id);
    for (const part of item.files) keys.add(dir + "/" + part.path);
}

async function addIdentities(files: WorkspaceFiles, keys: Set<string>) {
  const seen = new Set<string>();
  for (const id of await files.ids(".solobase/articles",".json")) {
    const item = await files.json(articleKey(id),z.object({ path:z.string(),version:z.string() }).strict());
    if (!item || (item.path && (!await articleLocation(files,id) || seen.has(item.path)))) conflict("文章身份需要核对 " + id);
    seen.add(item.path);
    keys.add(articleKey(id));
  }
  await addBookmarks(files,keys);
  for (const id of (await publicRoutes(files)).keys()) keys.add(routeKey(id));
  for (const edge of await manualEdges(files)) keys.add(`.solobase/links/${edge.id}.json`);
}

async function inventoryPath(files:WorkspaceFiles,keys:Set<string>,area:"tools"|"bookmarks",id:string) {
  const key = await storedPath(files,area,id);
  const index = locationKey(area,id);
  if (await files.bytes(index)) keys.add(index);
  return key;
}

async function addBookmarks(files:WorkspaceFiles,keys:Set<string>) {
  for (const item of await bookmarks(files)) keys.add(await inventoryPath(files,keys,"bookmarks",item.id));
  for (const id of await files.ids(".solobase/deleted",".json")) {
    if (keys.has(retired(id))) continue;
    await files.json(retired(id),z.object({type:z.literal("bookmark")}).strict());
    if (keys.has(bookmarkKey(id)) || keys.has(locationKey("bookmarks",id))) conflict("收藏与删除记录冲突 " + id);
    keys.add(retired(id));
  }
}

async function checkManaged(files: WorkspaceFiles, keys: Set<string>,version?:number) {
  for (const root of reservedNames) {
    if (!(await files.names(root)).length) continue;
    for (const relative of await files.packageFiles(root)) {
      const key = root + "/" + relative;
      if (/^\.solobase\/categories\/(tools|skills|workflows|agents|bookmarks)\/.+\/_index\.json$/.test(key)) {
        await files.json(key,z.object({ private:z.boolean() }).strict());
        keys.add(key);
      }
      // 旧格式保留原位，不把停用数据放入上传或可查询清单。
      if (version===2 && /^(?:capabilities\/[a-f0-9-]{36}\/CAPABILITY\.md|\.solobase\/capabilities\/[a-f0-9-]{36}\.json)$/.test(key)) continue;
      if (!keys.has(key)) conflict("未登记的资料文件 " + key);
      await files.locate(key);
    }
  }
}

/** UP-01 和读取正式资料共用校验。草稿允许不完整，但已登记的原件一个也不能少。 */
export async function verifyInventory(files: WorkspaceFiles): Promise<string[]> {
  const format = await inspectFormat(files.root);
  if (format.problem) conflict(format.problem);
  const keys = new Set<string>();
  if (!await files.bytes("_index.md")) conflict("缺少文库首页 _index.md");
  keys.add("_index.md");
  for (const name of await files.packageFiles("docs")) {
    await files.locate("docs/" + name);
    keys.add("docs/" + name);
  }
  if (format.sourceId) {
    keys.add(".solobase/format.json");
    if (await files.json(legacyMarker, legacyVersion)) keys.add(legacyMarker);
    const marker = await files.json(mcpMarker,mcpGovernance);
    if (marker && marker.sourceId !== format.sourceId) conflict("MCP 治理标记与资料源不符");
    if (marker) keys.add(mcpMarker);
    await addDrafts(files,keys);
    await addReceipts(files,keys);
    await addIdentities(files,keys);
    await verifyCaptures(files,keys);
    await checkManaged(files,keys,format.version);
  }
  return [...keys].sort();
}
