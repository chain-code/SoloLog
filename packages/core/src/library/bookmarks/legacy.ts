import { emptySkill } from "../../contract/workspace.ts";
import { alignLocations } from "../../vault/locations.ts";
import { parse } from "yaml";
import { z } from "zod";
import { LEGACY_BOOKMARKS_PATH, legacyLinks, type LegacyLink } from "../../contract/legacy.ts";
import { cleanName } from "../../contract/names.ts";
import type { ToolFields } from "../../contract/resources.ts";
import { folded, packagePlan, readPackage } from "../catalog/packages.ts";
import { resultKey } from "../catalog/records.ts";
import { sha256Hex } from "../../util/hash.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { claimsKey } from "../../vault/identities.ts";
import { proposedId } from "../../vault/publicRoutes.ts";
import { revise, type Originals } from "../../vault/revision.ts";
import type { WorkspaceFiles } from "../../vault/workspace.ts";
import { legacyTools } from "./legacyTools.ts";
import { bookmarkKey, bookmarks, identity, unsyncedCard } from "./service.ts";

export const legacyMarker = ".solobase/legacy-links.json";
export const legacyVersion = z.object({ version:z.string().regex(/^[a-f0-9]{64}$/), links:z.literal(true).optional() }).strict();
const source = "docs/" + LEGACY_BOOKMARKS_PATH;

function toolDefinition(link: LegacyLink) {
  const { host, pathname } = new URL(link.url);
  const key = link.repository?.toLowerCase() ?? host;
  const details = legacyTools.get(key) ?? legacyTools.get(host+pathname);
  const { title,folder,purpose,usage,output,url } = details ?? {
    title:link.label.slice(0,200),folder:link.group,purpose:link.label,usage:"",output:"",
  };
  const tool: ToolFields = { kind:"url",url:url ?? link.url,purpose,usage,output,platform:"",version:"" };
  if (url) tool.sourceUrl = link.url;
  return { title,folder,tool };
}

function toolFiles(id: string, link: LegacyLink, own: boolean, definition: ReturnType<typeof toolDefinition>) {
  const skill = emptySkill();
  const plan = packagePlan({ type:"tool", id, private:own, body:"", skill, ...definition }, [], []);
  const data = JSON.stringify({ id, type:"tool", version:sha256Hex(link.url) });
  return [...plan, {key:resultKey(id),data}, {key:claimsKey(id)+"/"+id+".json",data}];
}

function cardFiles(id: string, link: LegacyLink, own: boolean, paths:Set<string>) {
  const bookmark = unsyncedCard(link.url,link.label,link.repository);
  const folder = cleanName(link.group.replace(/\s*\/\s*/g,"与")) || "其他";
  const title = uniqueTitle(paths,folder,link.repository || link.label.slice(0,200));
  if (title !== bookmark.name) bookmark.title = title;
  return [{ key:bookmarkKey(id), data:JSON.stringify({bookmark, folder, private:own}) }];
}

function claim(seen: Set<string>, key: string) {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}

function rememberUrls(urls: Set<string>, tool?: ToolFields) {
  if (!tool) return;
  for (const url of [tool.url,tool.sourceUrl]) {
    if (url) urls.add(new URL(url).href);
  }
}

async function existing(files: WorkspaceFiles) {
  const cards = await bookmarks(files);
  const identities = new Set(cards.map(item=>identity(item.bookmark)));
  const titles = new Set(cards.map(item=>folded(item.folder+"/"+item.title)));
  const urls = new Set<string>();
  const paths = new Set<string>();
  for (const id of await files.ids(".solobase/tools",".json")) {
    const item = await readPackage(files,"tool",id,"catalog");
    paths.add(folded(item.path));
    rememberUrls(urls,item.draft?.tool);
  }
  return {identities,titles,urls,paths};
}

function uniqueTitle(paths: Set<string>, folder: string, name: string) {
  let title = name;
  let index = 1;
  while (!claim(paths,folded(folder+"/"+title))) {
    const suffix = " (" + ++index + ")";
    title = name.slice(0,200-suffix.length) + suffix;
  }
  return title;
}

function additions(link: LegacyLink, own: boolean, seen: Awaited<ReturnType<typeof existing>>, sourceId: string) {
  if (link.group === "工具库") {
    const definition = toolDefinition(link);
    if (seen.urls.has(link.url) || !claim(seen.urls,definition.tool.url)) return [];
    seen.urls.add(link.url);
    definition.title = uniqueTitle(seen.paths,definition.folder,definition.title);
    return toolFiles(proposedId(sourceId,"tool",link.url),link,own,definition);
  }
  const key = link.repository ? folded(link.repository) : link.url;
  if (!claim(seen.identities,key)) return [];
  return cardFiles(proposedId(sourceId,"bookmark",key),link,own,seen.titles);
}

function legacyPage(bytes: Buffer) {
  try {
    const { inner, body } = splitFile(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    if (inner === null && /^(?:---|\+\+\+)\r?\n/.test(body)) return;
    const fields = z.record(z.string(),z.unknown()).parse(inner ? parse(inner,{maxAliasCount:0}) : {});
    const flags = Object.entries(fields).filter(([name]) => name.toLowerCase() === "draft");
    return { body, private: flags.some(([,value]) => value !== false && value !== "false") };
  } catch { return; }
}

async function readLegacy(files: WorkspaceFiles) {
  const bytes = await files.bytes(source);
  if (!bytes) return;
  const page = legacyPage(bytes);
  if (!page) return;
  const links = legacyLinks(page.body);
  if (!links.length) return;
  // 同一个工具的官网和项目同时出现时，先处理能保留两个地址的仓库条目。
  links.sort((a,b)=>Number(Boolean(b.repository))-Number(Boolean(a.repository)));
  const parent = await files.bytes("docs/_index.md");
  const own = page.private || !!parent && legacyPage(parent)?.private !== false;
  return {bytes,links,own};
}

async function pendingPage(files: WorkspaceFiles) {
  const previous = await files.json(legacyMarker,legacyVersion);
  if (previous?.links) return;
  const page = await readLegacy(files);
  if (!page) return;
  const before: Originals = new Map();
  if (previous) {
    const marker = await files.bytes(legacyMarker);
    if (!marker) return;
    before.set(legacyMarker,marker);
    // 第一版已经处理工具和仓库，重放旧页会让已删除的收藏重新出现。
    page.links = page.links.filter(link=>!link.repository && link.group !== "工具库");
  }
  return { ...page, before };
}

/** RES-01、07 仅在已启用资料库的写锁内执行。旧页不改，导入记录与新资源同批落地。 */
export async function importLegacyLinks(files: WorkspaceFiles, journal: string, sourceId: string) {
  const page = await pendingPage(files);
  if (!page) return;
  const seen = await existing(files);
  const after: Originals = new Map();
  for (const link of page.links) {
    for (const change of additions(link,page.own,seen,sourceId)) after.set(change.key,Buffer.from(change.data));
  }
  const latest = await files.bytes(source);
  if (!latest || !page.bytes.equals(latest)) return;
  after.set(legacyMarker,Buffer.from(JSON.stringify({version:sha256Hex(page.bytes), links:true})));
  await alignLocations(files,page.before,after);
  await revise(files,journal,sourceId,page.before,after);
}
