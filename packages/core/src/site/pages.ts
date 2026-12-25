import { parse, type DefaultTreeAdapterMap } from "parse5";
import { z } from "zod";
import { LIBRARIES } from "../contract/libraries.ts";
import { ABOUT_PATH, LEGACY_BOOKMARKS_PATH } from "../contract/legacy.ts";
import { review, reviewPrivate } from "./review.ts";

type Element = DefaultTreeAdapterMap["element"];
type Node = DefaultTreeAdapterMap["node"];
export type Page = { ids: Set<string>; links: string[]; canonical: string[] };

function* elements(node: Node): Generator<Element> {
  if ("tagName" in node) yield node;
  if ("childNodes" in node) for (const child of node.childNodes) yield* elements(child);
}

const redirect = `location.replace(document.querySelector('link[rel="canonical"]').href + location.hash)`;
const redirects = new Set([redirect, redirect.replace(" + ", "+")]);
const active = new Set(["base", "iframe", "object", "embed", "template", "animate", "set", "foreignObject"]);
const scriptPath = /^\/(?:[^/\\?#\s]+\/)*js\/(?:core\/code-copy|dialog|reading)\.[\da-f]{64}\.js$/;
const indexPath = /^\/(?:[^/\\?#\s]+\/)*search\.[\da-f]{64}\.json$/;

/** 别名只接受主题中保留锚点的原文与 Hugo --minify 的输出，不执行其他内联代码。 */
function aliasScript(node: Element) {
  const child = node.childNodes[0];
  if (node.attrs.length || !child || !("value" in child)) return false;
  return redirects.has(child.value.trim());
}

/** 路径必须是站内指纹脚本。实际文件及摘要由 checkPages 和产物清单共同核实。 */
function themeScript(node: Element, attrs: Record<string, string>) {
  if (node.childNodes.length || !scriptPath.test(attrs.src)) return false;
  if (node.attrs.some(attr => !["src", "defer", "data-index"].includes(attr.name))) return false;
  return !("data-index" in attrs) || indexPath.test(attrs["data-index"]);
}

function checkElement(node: Element, attrs: Record<string, string>, alias: boolean, file: string) {
  if (active.has(node.tagName) || "http-equiv" in attrs || node.attrs.some(attr => /^on/i.test(attr.name))) {
    throw new Error(file + " 含未审核的活动内容");
  }
  if (node.tagName !== "script") return;
  const approved = alias ? aliasScript(node) : themeScript(node, attrs);
  if (!approved) throw new Error(file + " 含未审核的脚本");
}

const fixedTitles = new Set(["SoloBase","搜索 · SoloBase",...LIBRARIES.map(({title})=>title+" · SoloBase")]);

function elementText(node:Element,inside:boolean) {
  if (node.tagName==="img") return node.attrs.find(attr=>attr.name==="alt")?.value ?? "";
  if (node.tagName==="title") {
    const title=node.childNodes.map(child=>visibleText(child,true)).join("");
    return fixedTitles.has(title) ? "" : title;
  }
  const content = inside || ["article","p","li","summary","pre","code"].includes(node.tagName);
  const plainBlock = node.tagName==="div" && !node.attrs.length;
  return node.childNodes.map(child=>visibleText(child,content || plainBlock)).join("");
}

// 固定导航、搜索按钮和资源字段名称来自已锁定模板。只在资料内容、地址及非模板输出检查撤回词。
function visibleText(node: Node, inside = false): string {
  if ("value" in node) return inside ? node.value : "";
  if (!("childNodes" in node)) return "";
  if ("tagName" in node) return elementText(node,inside);
  return node.childNodes.map(child=>visibleText(child,inside)).join("");
}

function addLinks(page: Page, node: Element, attrs: Record<string,string>, diagrams?:Set<string>) {
  for (const name of ["href","src","data-index"]) {
    const link = attrs[name];
    if (!link || (name==="src" && node.tagName==="img" && diagrams?.has(link))) continue;
    page.links.push(link);
  }
}

export function readPage(file: string, text: string, alias: boolean, forbidden: string[], diagrams?: Set<string>): Page {
  const page: Page = { ids: new Set(), links: [], canonical: [] };
  const document = parse(text);
  review(file,text,[]);
  review(file,text.includes("<") ? visibleText(document) : text,forbidden);
  for (const node of elements(document)) {
    const attrs = Object.fromEntries(node.attrs.map(attr=>[attr.name,attr.value]));
    checkElement(node,attrs,alias,file);
    if (attrs.id) page.ids.add(attrs.id);
    if (node.tagName === "link" && attrs.rel === "canonical") page.canonical.push(attrs.href);
    addLinks(page,node,attrs,diagrams);
  }
  reviewPrivate(file,page.links.join("\n"),forbidden.filter(token=>token.includes("/")));
  return page;
}

function local(url: URL, base: URL) {
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error("站内地址越界 " + url.pathname);
  }
  return decodeURIComponent(url.pathname.slice(base.pathname.length)) + (url.pathname.endsWith("/") ? "index.html" : "");
}

function verifyLink(value: string, base: URL, current: URL, pages: Map<string,Page>, files:Set<string>) {
  const url = new URL(value,current);
  if (!["http:","https:","mailto:","tel:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("链接含凭据或未知协议");
  }
  if (url.origin !== base.origin) return;
  const target = local(url,base);
  if (!files.has(target)) throw new Error("未公开的链接 " + target);
  if (url.hash && !pages.get(target)?.ids.has(decodeURIComponent(url.hash.slice(1)))) {
    throw new Error("缺少目标锚点 " + target + url.hash);
  }
}

function checkCanonical(page: Page, file: string, target: string, base: URL, current: URL) {
  const error = file + " 规范地址不符";
  if (page.canonical.length !== 1) throw new Error(error);
  const canonical = new URL(page.canonical[0],current);
  if (canonical.search || canonical.hash || local(canonical,base) !== target) throw new Error(error);
}

export function checkPages(pages: Map<string,Page>, aliases: Map<string,string>, base: URL, files: Set<string>) {
  for (const [file,page] of pages) {
    const current = new URL(file.replace(/index\.html$/,""),base);
    if (file !== "404.html") checkCanonical(page,file,aliases.get(file) ?? file,base,current);
    try {
      for (const value of page.links) verifyLink(value,base,current,pages,files);
    } catch (error) {
      throw new Error(file + " " + String(error),{cause:error});
    }
  }
}

const search = z.array(z.strictObject({
  route:z.string(), section:z.string(), title:z.string(), content:z.string().optional(),
  breadcrumbs:z.array(z.string()).optional(), headings:z.array(z.strictObject({anchor:z.string(),title:z.string(),text:z.string().optional()})),
}));

function checkHeadings(page: Page | undefined, file: string, headings: { anchor: string }[]) {
  for (const {anchor} of headings) {
    if (!page?.ids.has(anchor)) throw new Error("搜索结果缺少锚点 "+file+"#"+anchor);
  }
}

// 只有这两个原文件换了栏目。仍以生成清单核对完整地址，不接受索引自报的范围。
function searchSection(name: string, file: string) {
  if (name === "content/docs/" + ABOUT_PATH) return "about";
  if (name === "content/docs/" + LEGACY_BOOKMARKS_PATH) return "bookmarks";
  return file.split("/")[0];
}

export function checkSearch(data: string, pages: Map<string,Page>, expected: Map<string,string>, base: URL, forbidden:string[]) {
  const records = search.parse(JSON.parse(data));
  review("搜索索引", JSON.stringify(records), forbidden);
  const remaining = new Map<string, string>();
  for (const [name, file] of expected) {
    remaining.set(file, searchSection(name, file));
  }
  for (const record of records) {
    const file = local(new URL(record.route,base),base);
    if (remaining.get(file) !== record.section) throw new Error("搜索地址越界或重复 "+file);
    remaining.delete(file);
    checkHeadings(pages.get(file), file, record.headings);
  }
  for (const [name,file] of expected) {
    if (!name.endsWith("/_index.md") && remaining.has(file)) throw new Error("缺少搜索记录 "+file);
  }
}
