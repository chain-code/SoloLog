import type { LibraryKey } from "../contract/libraries.ts";
import { compareReadingTitles, resourceKey, type ResourceRef } from "../contract/resources.ts";
import { isPublic } from "../contract/visibility.ts";
import { approvedPages, articleInputs, type PublicArticle } from "./articles.ts";
import { resourceInputs, type ResourceCandidate } from "./resources.ts";
import { addressKey, publicSegments } from "./routes.ts";
import { skillInputs, type SkillCandidate } from "./skills.ts";

export interface SiteBatch {
  articles: readonly PublicArticle[];
  skills: readonly (SkillCandidate & { id: string })[];
  resources: readonly ResourceCandidate[];
  links: readonly { from: ResourceRef; to: ResourceRef; kind: "body" | "dependency" | "manual" | "source"; approved: boolean }[];
  aliases: readonly { target: ResourceRef; route: string; approved: boolean }[];
}

type Meta = { aliases?: string[]; relations?: string[]; incoming?: string[] };
const visible = (item: Pick<SkillCandidate, "private" | "inherited" | "state">) =>
  item.state === "archived" && isPublic(item);

function destinations(articles: readonly PublicArticle[], skills: SiteBatch["skills"], resources: SiteBatch["resources"]) {
  const routes = new Map<string, string>();
  function register(ref: ResourceRef, route: string) {
    if (routes.has(resourceKey(ref))) throw new Error(`公开身份重复：${route}`);
    routes.set(resourceKey(ref), route);
  }
  for (const page of articles) if (page.id) register({ type: "article", id: page.id }, page.route);
  for (const skill of skills) register({ type: "skill", id: skill.id }, skill.route);
  for (const item of resources) register(item, item.route);
  return routes;
}

function related(links: SiteBatch["links"], routes: Map<string, string>) {
  const metadata = new Map<string, Meta>();
  const publicEdges = links.filter(link => link.approved && ["dependency", "body"].includes(link.kind));
  for (const link of publicEdges) {
    const from = routes.get(resourceKey(link.from));
    const to = routes.get(resourceKey(link.to));
    if (!from || !to || from === to) continue;
    connect(metadata,from,to,"relations");
    connect(metadata,to,from,"incoming");
  }
  return metadata;
}

function connect(table:Map<string,Meta>,route:string,to:string,field:"relations"|"incoming") {
  const info = table.get(route) ?? {};
  const targets = info[field] ??= [];
  if (!targets.includes(to)) targets.push(to);
  table.set(route,info);
}

function oldAddresses(aliases: SiteBatch["aliases"], routes: Map<string, string>, metadata: Map<string, Meta>) {
  const used = new Set<string>();
  for (const alias of aliases) {
    const route = routes.get(resourceKey(alias.target));
    if (!route || !alias.approved) continue;
    publicSegments(alias.route, route.split("/")[0] as LibraryKey);
    const address = addressKey(alias.route);
    if (used.has(address)) throw new Error(`公开旧地址重复：${alias.route}`);
    used.add(address);
    const prior = metadata.get(route);
    metadata.set(route, { ...prior, aliases: [...(prior?.aliases || []), "/" + alias.route + "/"] });
  }
  return used;
}

// 工作流只署名当批可见且获准的直接依赖。正文引用和手工边不授予署名资格。
function performers(links: SiteBatch["links"], skills: SiteBatch["skills"], resources: SiteBatch["resources"]) {
  const names = new Map<string, {title:string;route:string}>();
  for (const skill of skills) names.set(resourceKey({ type: "skill", id: skill.id }), {title:skill.title,route:skill.route});
  for (const item of resources) {
    if (item.type === "agent" || item.type === "tool") names.set(resourceKey(item), {title:item.title,route:item.route});
  }
  const pair = (from: ResourceRef, to: ResourceRef) => JSON.stringify([resourceKey(from), resourceKey(to)]);
  const allowed = new Set(links.filter(link => link.kind === "dependency" && link.approved)
    .map(link => pair(link.from, link.to)));
  return (from: ResourceRef, to: ResourceRef) => allowed.has(pair(from, to)) ? names.get(resourceKey(to)) : undefined;
}

/** LINK-01、RES-09 先确定两端的公开资格，再从稳定身份生成公开路由。绝不把源 ID 写到 Hugo。 */
export function siteInputs(batch: SiteBatch) {
  const articles = approvedPages(batch.articles);
  const skills = batch.skills.filter(visible);
  const resources = batch.resources.filter(visible);
  const routes = destinations(articles, skills, resources);
  const metadata = related(batch.links, routes);
  const aliases = oldAddresses(batch.aliases, routes, metadata);
  const pages = resourceInputs(resources, metadata, performers(batch.links, skills, resources));
  const files = { ...articleInputs(articles, metadata), ...skillInputs(skills, metadata), ...pages };
  for (const file of Object.keys(files)) {
    const route = file.replace(/(?:\/_index)?\.md$/, "");
    if (aliases.has(addressKey(route))) throw new Error(`公开地址重复：${route}`);
  }
  return ranked(files);
}

/** Hugo 的 ByTitle 会按站点语言排序。先按文库标题规则计算同权次序，权重和分组仍由模板处理。 */
function ranked(files:Record<string,string>) {
  const entries = Object.entries(files).map(([key,data])=>{
    const end = data.indexOf("\n");
    const front = JSON.parse(data.slice(0,end));
    return {key,front,text:data.slice(end),order:String(front.title).toLowerCase()};
  });
  const order = [...new Set(entries.map(row=>row.order))].sort(compareReadingTitles);
  const rank = new Map(order.map((title,index)=>[title,index+1]));
  for (const {key,front,text,order} of entries) {
    files[key]=JSON.stringify({...front,sbRank:rank.get(order)})+text;
  }
  return files;
}
