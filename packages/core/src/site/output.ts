import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { LIBRARIES } from "../contract/libraries.ts";
import { sha256Hex } from "../util/hash.ts";
import { checkPages, checkSearch, readPage, type Page } from "./pages.ts";
import { addressKey } from "./routes.ts";

export const indexFile = (route:string) => (route ? addressKey(route)+"/" : "")+"index.html";
const rootFiles = [...LIBRARIES.slice(1).map(item=>item.key),"search"].map(key=>key+"/_index.md");

export function publicPlan(inputs:Record<string,string>, assets:Record<string,string>, theme?:Record<string,string>) {
  const pages = new Map<string,string>();
  const aliases = new Map<string,string>();
  const searchPages = new Map<string,string>();
  const diagrams = new Map<string,Set<string>>();
  for (const name of [...rootFiles, ...Object.keys(inputs)]) {
    const route = name.replace(/(?:^|\/)_index\.md$|\.md$/,"");
    const file = indexFile(route);
    pages.set("content/"+name,file);
    const meta = JSON.parse(inputs[name]?.split("\n",1)[0] ?? "{}");
    if (!meta.bookSearchExclude) searchPages.set("content/"+name,file);
    if (meta.sbDiagrams) {
      const urls = Object.values<string>(meta.sbDiagrams).map(svg=>"data:image/svg+xml;base64,"+Buffer.from(svg).toString("base64"));
      diagrams.set(file,new Set(urls));
    }
    for (const alias of meta.aliases ?? []) aliases.set(indexFile(alias.slice(1,-1)),file);
  }
  const images = Object.entries(assets).map(([key,data])=>["public/"+key,sha256Hex(Buffer.from(data,"base64"))] as const);
  return {pages,aliases,searchPages,diagrams,theme,images:new Map<string,string>(images)};
}
export type PublicPlan = ReturnType<typeof publicPlan>;

const compiled = /^(?:css\/(?:compiled\/main|reading-tokens|reading|site)\.[a-f0-9]{64}\.css|js\/(?:core\/code-copy|dialog|reading)\.[a-f0-9]{64}\.js|search\.[a-f0-9]{64}\.json)$/;
export function themeFile(key:string) {
  return key==="logo.png" || key==="sky.svg" || compiled.test(key);
}

async function* files(root:string, prefix=""): AsyncGenerator<[string,Buffer]> {
  const dir = path.join(root,prefix);
  if (!(await lstat(dir)).isDirectory()) throw new Error("产物目录不是独立目录 "+prefix);
  for (const entry of await readdir(dir,{withFileTypes:true})) {
    const name = prefix+entry.name;
    if (entry.isDirectory()) yield* files(root,name+"/");
    else {
      if (!entry.isFile()) throw new Error("禁止链接或特殊文件 "+name);
      yield [name,await readFile(path.join(root,name))];
    }
  }
}

// Hugo 仅为这些静态资源加指纹。搜索数据和模板生成的对话框脚本随站点变化。
function checkAsset(name:string, digest:string, theme:Record<string,string>) {
  if (name.startsWith("search.") || name.startsWith("js/dialog.")) return;
  const key = name.replace(/\.[a-f0-9]{64}\./,".");
  const original = theme["themes/solobase/assets/"+key] ?? theme["themes/hextra/assets/"+key];
  if (original!==digest) throw new Error("静态资源与离线主题不符 "+name);
}

function auxiliary(name:string, digest:string, {images,theme}:PublicPlan) {
  if (images.has(name)) {
    if (images.get(name)!==digest) throw new Error("公开附件摘要不符 "+name);
  } else if (!themeFile(name) || (compiled.test(name) && !name.includes(digest))) {
    throw new Error("未批准的产物或摘要不符 "+name);
  } else if (theme) checkAsset(name,digest,theme);
}

/** 清单只来自实际核验过的字节，不以文件日期或 Git 忽略规则判定是否属于本次构建。 */
export async function checkOutput(root:string, plan:PublicPlan, url:string, forbidden:string[]) {
  const expected = new Set(["404.html", ...plan.pages.values(), ...plan.aliases.keys()]);
  const pages = new Map<string,Page>();
  const searches:string[] = [];
  const manifest:Record<string,string> = Object.create(null);
  for await (const [name,bytes] of files(root)) {
    const digest = sha256Hex(bytes);
    manifest[name] = digest;
    if (expected.has(name)) pages.set(name, readPage(name,bytes.toString(),plan.aliases.has(name),forbidden,plan.diagrams.get(name)));
    else auxiliary(name,digest,plan);
    if (name.endsWith(".json")) searches.push(bytes.toString());
  }
  for (const name of [...expected,...plan.images.keys()]) if (!manifest[name]) throw new Error("缺少公开产物 "+name);
  if (searches.length!==1) throw new Error("全站搜索索引缺失或重复");
  const base = new URL(url);
  checkPages(pages, plan.aliases, base, new Set(Object.keys(manifest)));
  checkSearch(searches[0],pages,plan.searchPages,base,forbidden);
  return manifest;
}
