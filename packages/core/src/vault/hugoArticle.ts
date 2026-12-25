import path from "node:path";
import { mkdir, realpath } from "node:fs/promises";
import isPathInside from "is-path-inside";
import { buildTree } from "./tree.ts";
import type { TreeNode } from "../contract/vault.ts";
import { WorkspaceFiles } from "./workspace.ts";
import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";
import { ARTICLE_HEADER } from "./template.ts";
import { splitFile, withEol } from "./frontMatterEdit.ts";

const comments = ARTICLE_HEADER.split("\n").filter(row=>row.startsWith("# "));
const names = ["title","date","weight","draft","publishDate","expiryDate","lastmod","special",
  ...comments.map(row=>row.slice(2,row.indexOf(":")))];
const canonical = new Map(names.map(name=>[name.toLowerCase(),name]));
canonical.set("wight","weight");

function fallback(key:string) {
  if (key==="_index.md") return "首页";
  const name = path.posix.basename(key).replace(/\.md$/i,"");
  if (name!=="_index") return name;
  return key==="docs/_index.md" ? "知识库" : path.posix.basename(path.posix.dirname(key));
}

function flag(key:string, name:string, value:unknown) {
  if (!/^(true|false)$/i.test(String(value))) throw new Error(key+" 的 "+name+" 不是布尔值");
  return String(value).toLowerCase()==="true";
}

function weight(key:string,value:unknown) {
  if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error(key+" 的权重格式异常");
  return Number(value);
}

function scalar(key:string, name:string, value:unknown) {
  if (name==="draft" || name==="special" || name.startsWith("book")) return flag(key,name,value);
  if (name==="weight") return weight(key,value);
  if (name==="title") return String(value ?? "").trim() || fallback(key);
  return typeof value==="string" ? value.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/,"$1T$2") : value;
}

function normalizeFields(key:string, inner:string, missingWeight:number) {
  const doc = parseDocument(inner.trim() ? inner : "{}");
  if (doc.errors.length || !isMap(doc.contents)) throw new Error(key+" 的 YAML 头无效");
  const seen = new Set<string>();
  doc.contents.flow=false;
  normalizePairs(key,doc.contents,seen);
  if (!seen.has("title")) doc.set("title",fallback(key));
  if (!seen.has("weight")) doc.set("weight",missingWeight);
  return doc;
}

function normalizePairs(key:string,fields:YAMLMap,seen:Set<string>) {
  for (const pair of fields.items) {
    if (!isScalar(pair.key)) throw new Error(key+" 包含复杂属性名");
    const name = canonical.get(String(pair.key.value).toLowerCase());
    if (!name) continue;
    if (seen.has(name) || !isScalar(pair.value)) throw new Error(key+" 的属性重复或无效 "+name);
    seen.add(name);
    pair.key.value=name;
    pair.value.value=scalar(key,name,pair.value.value);
    if (typeof pair.value.value!=="string") pair.value.type="PLAIN";
  }
}

function normalizedHeader(key:string, inner:string, missingWeight:number) {
  const doc = normalizeFields(key, inner, missingWeight);
  const header = doc.toString({lineWidth:0}).trimEnd();
  const extra = comments.filter(row=>!new RegExp("^(?:#\\s*)?"+row.slice(2,row.indexOf(":"))+"\\s*:","im").test(header));
  if (!extra.length) return header;
  doc.comment = [doc.comment,...extra.map(line=>line.slice(1))].filter(Boolean).join("\n");
  return doc.toString({lineWidth:0}).trimEnd();
}

/** RES-06 只供隔离副本转换。原文 BOM、换行、正文及未知字段保持原样。 */
export function hugoArticle(key:string, raw:string, missingWeight=1) {
  const {bom,eol,inner,body} = splitFile(raw);
  if (inner===null && /^(?:---|\+\+\+)(?:\r?\n|$)/.test(body)) throw new Error(key+" 的文章头无法识别");
  const yaml = normalizedHeader(key,inner ?? "",missingWeight);
  return bom + withEol("---\n"+yaml+"\n---\n",eol) + body;
}

// 无权重项在桌面排在同级有权重项之后。保留这个分界，同组再由标题排序。
function missingWeights(nodes:TreeNode[], weights=new Map<string,number>()) {
  const next={section:1,article:1};
  for (const {type,weight} of nodes) {
    if (weight!==undefined) next[type]=Math.max(next[type],weight+1);
  }
  for (const node of nodes) {
    const file=node.type==="section" ? node.indexPath : node.path;
    if (file && node.weight===undefined) weights.set("docs/"+file,next[node.type]);
    if (node.children) missingWeights(node.children,weights);
  }
  return weights;
}

function checkArticle(key:string, data:Buffer, missingWeight?:number) {
  const raw=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(data);
  if (/\/(?:agents|claude)\.md$/i.test(key) && !splitFile(raw).inner) return;
  const normalized=hugoArticle(key,raw,missingWeight);
  if (normalized!==hugoArticle(key,normalized) || splitFile(raw).body!==splitFile(normalized).body) {
    throw new Error(key+" 正文或重复转换核对失败");
  }
  return {normalized,changed:raw!==normalized};
}

async function prepareOutput(source:string,destination:string) {
  const root=await realpath(source);
  const target=path.join(await realpath(path.dirname(destination)),path.basename(destination));
  if (isPathInside(target,root) || root===target) throw new Error("请指定独立的新目录");
  await mkdir(target);
  return {input:new WorkspaceFiles(root,()=>{}),output:new WorkspaceFiles(target,()=>{})};
}

/** RES-06 生成可独立核对的资料副本，拒绝复用目标和向原资料树内写入。 */
export async function copyArticles(source:string, destination:string) {
  const {input,output}=await prepareOutput(source,destination);
  const names=(await input.packageFiles("docs")).map(name=>"docs/"+name);
  if (await input.bytes("_index.md")) names.unshift("_index.md");
  const weights=missingWeights(await buildTree(path.join(input.root,"docs")));
  const result={articles:0,assets:0,changed:0};
  for (const key of names) {
    if (/(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(key)) continue;
    const data=await input.bytes(key);
    if (!data) throw new Error(key+" 已移除");
    if (!/\.md$/i.test(key)) {
      await output.create(key,data);
      result.assets++;
      continue;
    }
    const article=checkArticle(key,data,weights.get(key));
    if (!article) continue;
    await output.create(key,article.normalized);
    result.articles++;
    if (article.changed) result.changed++;
  }
  return result;
}
