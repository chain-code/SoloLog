import { lstat, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { siteInputs } from "../site/collection.ts";
import { publicPlan, themeFile } from "../site/output.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { digest, type Manifest } from "./artifacts.ts";
import { validSnapshot, type PublicSnapshot } from "./snapshot.ts";
import type { Target } from "./target.ts";

interface Baseline {
  source: string;
  target: string;
  head: string;
  files: Manifest;
  revision: string;
  record: PublicSnapshot;
}

type LocalPublication = Pick<Target,"remote"|"branch"|"identity"|"head">;
function location(directory:string,source:string,target:LocalPublication) {
  const key = sha256Hex(JSON.stringify([source,target.remote,target.branch]));
  return path.join(directory,"publication",key+".json");
}

export async function saveBaseline(directory:string,target:Target, value:Baseline) {
  const file = location(directory,value.source,target);
  const parent = path.dirname(file);
  await mkdir(parent,{recursive:true});
  if (!(await lstat(parent)).isDirectory()) throw new Error("公开记录目录不能是链接");
  const data = JSON.stringify(value);
  await writeFileAtomic(file, JSON.stringify({version:1,checksum:sha256Hex(data),value}));
}

function verify(value:Baseline, source:string, target:Target) {
  const {prior:deployed = target} = target;
  if (value.source!==source || value.target!==target.identity || value.head!==deployed.head) return false;
  return deployed.head===target.tip && digest(value.files)===digest(deployed.files) && validSnapshot(value.record);
}

function readableError(error:unknown) {
  return error instanceof SyntaxError || error instanceof TypeError || isErrno(error,"ENOENT");
}

/** 损坏或已与部署提交分离的记录不提供任何正文、路径或权限依据。 */
export function baseline(directory:string,source:string,target:Target) {
  return stored(directory,source,target,value=>verify(value,source,target));
}

export function localBaseline(directory:string,source:string,target:LocalPublication) {
  return stored(directory,source,target,value=>value.source===source && value.target===target.identity &&
    value.head===target.head && validSnapshot(value.record));
}

async function stored(directory:string,source:string,target:LocalPublication,valid:(value:Baseline)=>boolean):Promise<Baseline|undefined> {
  const file = location(directory,source,target);
  try {
    if (!(await lstat(path.dirname(file))).isDirectory()) return;
    if (!(await lstat(file)).isFile()) return;
    const {value,version,checksum} = JSON.parse(await readFile(file,"utf8"));
    if (version!==1 || checksum!==sha256Hex(JSON.stringify(value))) return;
    if (valid(value)) return value;
  } catch (error) {
    if (!readableError(error)) throw error;
  }
}

function oldOutput(key:string) {
  return /^(?:(?:docs|skills|tools|agents|workflows|bookmarks|search)\/(?:[^/]+\/)*)?(?:index\.html|index\.xml)$/.test(key)
    || /^(?:sitemap\.xml|(?:search|index)(?:\.[0-9a-f]+)?\.(?:json|js))$/.test(key)
    || /^public\/docs\/.+\.(png|gif|webp|jpg|jpeg)$/i.test(key);
}

function derived(file:string,hash:string,trusted:boolean) {
  if (!themeFile(file)) return false;
  if (file==="logo.png" || file==="sky.svg") return true;
  if (!file.includes(hash)) throw new Error("旧资源文件名与摘要不符 "+file);
  return trusted || !file.startsWith("search.");
}

export function removals(files:Manifest,record:PublicSnapshot,trusted:boolean) {
  const {pages,aliases,images} = publicPlan(siteInputs(record.batch),record.assets);
  const keep = new Set(["CNAME",".nojekyll","404.html",...pages.values(),...aliases.keys(),...images.keys()]);
  const removed:string[] = [], stale:string[] = [];
  for (const file of Object.keys(files).sort()) {
    if (keep.has(file) || derived(file,files[file],trusted)) continue;
    if (trusted) removed.push(file);
    else if (oldOutput(file)) stale.push(file);
    else throw new Error("部署仓库存在归属不明的文件，请先核对 "+file);
  }
  return {removed,stale};
}
