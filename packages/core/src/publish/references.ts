import path from "node:path";
import MarkdownIt from "markdown-it";
import { reference, same } from "../contract/resources.ts";
import type { Entry } from "./projection.ts";
import { articleView } from "../site/articles.ts";
import type { SiteBatch } from "../site/collection.ts";
import { addressKey } from "../site/routes.ts";
import { imageContentType } from "../vault/paths.ts";
import { conflict, type WorkspaceFiles } from "../vault/workspace.ts";
import { hidden, type Sources } from "../library/publication.ts";

const parser = new MarkdownIt();
function target(href:string,image:boolean,route:string,dir:string) {
  if (href.startsWith("#")) return;
  if (image && /[#?]/.test(href) && !/^https?:\/\/[^?#]+\?x-oss-process=image\/[a-zA-Z0-9_,./%-]+$/.test(href)) {
    conflict("请核对图片参数 " + route);
  }
  if (/^https?:/i.test(href)) return;
  const name = decodeURIComponent(href.split(/[?#]/)[0]);
  const key = path.posix.join(dir,name);
  if (image) return {image:picture(name,key,route)};
  const address = name.startsWith("/") ? name.slice(1) : key;
  return {route:addressKey(address.replace(/(?:\/_index)?\.md$|\/$/i,""))};
}

function picture(name:string,key:string,route:string) {
  if (name.startsWith("/") || !key.startsWith("docs/") || !imageContentType(key)) conflict("请核对图片 " + route);
  return key;
}

function* referencesIn(item:Entry) {
  if (!item.page) return;
  const dir = item.page.section ? item.route : path.posix.dirname(item.route);
  // 附件和正文关联只从实际展示的 Markdown 提取，与站点生成使用同一份内容。
  for (const block of parser.parse(articleView(item.page).body,{})) {
    if (!block.children) continue;
    for (const token of block.children) {
      const image = token.type==="image";
      const href = token.attrGet(image ? "src":"href");
      if (href) yield target(String(href),image,item.route,dir);
    }
  }
}

function destinations(item:Entry) {
  const images = new Set<string>();
  const links = new Set<string>();
  for (const result of referencesIn(item)) {
    if (result?.image) images.add(result.image);
    if (result?.route) links.add(result.route);
  }
  return {images,links};
}

export function pictureKeys(item:Entry) {
  return [...destinations(item).images];
}

// 发布前核对图片类型。单靠扩展名不能把改名后的程序或压缩包带入站点。
const headers:Record<string,RegExp> = {
  "image/jpeg":/^\xff\xd8\xff/,
  "image/gif":/^GIF8[79]a/, "image/bmp":/^BM/,
  "image/webp":/^RIFF[\s\S]{4}WEBP/, "image/avif":/^[\s\S]{4}ftypavi[fs]/,
};
function checkPicture(key:string,bytes:Buffer) {
  const type = imageContentType(key)!;
  if (type==="image/png") {
    if (bytes.toString("hex",0,8)!=="89504e470d0a1a0a") conflict("图片内容与格式不符 "+key);
  } else if (type==="image/svg+xml") {
    const xml = bytes.toString("utf8");
    if (!/<svg\b/i.test(xml) || /<(?:script|foreignObject|!DOCTYPE)\b|\bon\w+\s*=|javascript:/i.test(xml)) conflict("请核对 SVG "+key);
  } else if (!headers[type].test(bytes.toString("latin1",0,12))) conflict("图片内容与格式不符 "+key);
}

export async function pictures(files:WorkspaceFiles,docs:Entry[],source:Sources,previous?:Record<string,string>) {
  const assets:Record<string,string> = {};
  const versions:Record<string,string> = {};
  for (const page of docs) {
    for (const key of pictureKeys(page)) {
      const bytes = await files.bytes(key);
      if (!bytes || hidden(key,source.blocked)) conflict(`${page.route} 图片缺失或已转私有 ${key}`);
      checkPicture(key,bytes);
      versions[key] = bytes.toString("base64");
      assets[key] = previous ? previous[key] : versions[key];
    }
  }
  return {assets,versions};
}

function bodyLinks(item:Entry,routes:Map<string,Entry>) {
  const refs = [];
  for (const route of destinations(item).links) {
    const target = routes.get(route);
    if (target) refs.push(reference(target));
  }
  return refs;
}

function approvedPair(item:Entry,updated:Set<string>,links:SiteBatch["links"]) {
  return (id:string) => updated.has(item.id) || links.some(link=>same(link.from,item) && link.to.id===id);
}

export function approvedLinks(chosen:Map<string,Entry>,source:Sources,updated:Set<string>,previous?:SiteBatch) {
  const links:SiteBatch["links"][number][] = [];
  const allowed = previous ? previous.links : [];
  const routes = new Map([...chosen.values()].map(item=>[addressKey(item.route),item]));
  for (const item of chosen.values()) {
    const from = reference(item);
    const accepted = approvedPair(item,updated,allowed);
    const current = source.all.get(item.id)!;
    const dependencies = current.detail ? current.detail.dependencies : [];
    for (const to of dependencies.filter(dep=>chosen.has(dep.id) && accepted(dep.id))) {
      links.push({from,to,kind:"dependency",approved:true});
    }
    for (const to of bodyLinks(item,routes)) {
      if (accepted(to.id)) links.push({from,to,kind:"body",approved:true});
    }
  }
  return links;
}

export function approvedResource(item:Entry,chosen:Map<string,Entry>,links:SiteBatch["links"]):SiteBatch["resources"] {
  const resource = item.resource;
  if (!resource) return [];
  const targets = links.filter(edge=>edge.from.id===item.id).map(edge=>edge.to.id);
  if (resource.type==="agent") {
    const capabilities = [...new Set(targets.map(id=>chosen.get(id)!.title))];
    return [{...resource,fields:{...resource.fields,capabilities}}];
  }
  if (resource.type==="workflow") {
    const steps = resource.fields.steps.map(step=>{
      if (!step.executor || targets.includes(step.executor.id)) return step;
      return {...step,executor:{type:step.executor.type,id:""}};
    });
    return [{...resource,fields:{...resource.fields,steps}}];
  }
  return [resource];
}
