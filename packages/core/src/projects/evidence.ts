import { lstat, open, readdir, realpath } from "node:fs/promises";
import type { BigIntStats } from "node:fs";
import path from "node:path";
import { AppError } from "../contract/errors.ts";
import type { ProjectEvidence } from "../contract/projects.ts";
import { tokenize } from "../index/tokenize.ts";
import { credential } from "../util/credential.ts";
import type { Registered } from "../settings/projects.ts";
import { isErrno } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";

export const excludedName = /^\.|[\\:\r\n]|^(?:node_modules|dist|target|build|coverage|__pycache__)$|(?:secrets?|credentials?|private[-_.]?key|password|token|\.env)(?:[.-]|$)/i;
const textFile = /\.(?:[cm]?[jt]sx?|vue|py|rs|go|java|kt|cs|cpp|hpp|cc|c|h|rb|php|sh|bash|ps1|bat|cmd|sql|md|txt|toml|ya?ml|json|log)$/i;
const binary = /\.(?:exe|bin|appimage)$/i;
const changed = () => new AppError("conflict","取证文件已变化，请重新提炼");
export const unsafeText = (text: string) => credential(text)
  || /\b[a-z]:[\\/]|\\\\[^\\]+\\|(?:^|[\s"'(=])\/(?!api\/)[\w.-]+\//im.test(text) || text.includes("\0");

async function* candidates(root: string, question: string) {
  const dirs = [""];
  while (dirs.length) {
    const prefix = dirs.shift()!;
    const directory = path.resolve(root,prefix);
    if (await realpath(directory).catch(() => "") !== directory) continue;
    const entries = await readdir(directory,{withFileTypes:true}).catch(() => []);
    for (const entry of entries) {
      if (excludedName.test(entry.name) || /^vendor$/i.test(entry.name)) continue;
      const file = prefix + entry.name;
      if (entry.isDirectory()) {
        if (question.includes(file.toLowerCase()+"/")) dirs.unshift(file+"/");
        else dirs.push(file+"/");
      }
      if (!entry.isFile() || !(textFile.test(file) || (binary.test(file) && question.includes(entry.name.toLowerCase())))) continue;
      yield file;
    }
  }
}

function sameFile(before: BigIntStats, info: BigIntStats) {
  return info.dev === before.dev && info.ino === before.ino && info.nlink === 1n;
}

/** 路径仅来自宿主枚举。打开的文件句柄、当前目录项和真实路径必须仍指向原件。 */
export async function bytes(root: string, file: string, large = binary.test(file)) {
  const location = path.join(root,file);
  const before = await lstat(location,{bigint:true});
  const limit = large ? 20_971_520 : 262_144;
  if (!before.isFile() || before.nlink !== 1n || await realpath(location) !== location) throw changed();
  if (before.size > limit) throw new AppError("bad_request",file+" 超过 "+(large?"20 MiB":"256 KiB")+"，无法完整收录");
  const handle = await open(location,"r");
  try {
    const info = await handle.stat({bigint:true});
    if (!sameFile(before, info) || await realpath(location) !== location) throw changed();
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

export async function verifiedBytes(root: string, evidence: ProjectEvidence, allowMissing = false) {
  const data = await bytes(root,evidence.path).catch((error: unknown) => {
    if (allowMissing && isErrno(error,"ENOENT")) return;
    throw changed();
  });
  if (data && sha256Hex(data) !== evidence.version) throw changed();
  return data;
}

export function script(file: string, text: string) {
  if (/\.(?:sh|bash|bat|cmd|ps1)$/i.test(file)) return !/^\s*(?:function\b|\w+\s*\(\s*\)\s*\{)/i.test(text);
  return /\.(?:[cm]?js|py|rb|php)$/i.test(file) && /^#!|__name__\s*==\s*["']__main__|require\.main\s*===|process\.argv|^print\(/m.test(text);
}

function rank(lines: string[], terms: string[]) {
  let score = 0;
  let at = 0;
  lines.forEach((line,index) => {
    const value = line.toLowerCase();
    const points = terms.reduce((sum,term) => sum + (value.includes(term) ? term.length : 0),0);
    if (points > score) { score = points; at = index; }
  });
  return {at,score};
}

function segment(file: string, data: Buffer, query: string, terms: string[]) {
  if (binary.test(file)) {
    return { line:0, end:0, excerpt:`仅核对文件，大小 ${data.length} 字节`, score:100, toolFile:true };
  }
  const text = data.toString("utf8");
  if (unsafeText(text) || !text.trim()) return;
  const lines = text.trimEnd().split(/\r?\n/);
  const {score,at} = rank(lines,terms);
  const explicit = query.includes(path.basename(file).toLowerCase());
  if (!explicit && !score) return;
  const first = Math.max(0,at-4);
  const sample = lines.slice(first,at+5).map(line=>line.slice(0,320));
  return {line:first+1,end:first+sample.length,excerpt:sample.join("\n"),score:explicit ? 100+score : score,toolFile:script(file,text)};
}

async function* withinLimit(root:string,names:string,limited?:()=>void) {
  let count = 0;
  for await (const file of candidates(root,names)) {
    count++;
    if (count === 801) limited?.();
    if (count <= 800 || names.includes(path.basename(file).toLowerCase())) yield file;
  }
}

export async function gather(project: Registered, topic: string, previous: ProjectEvidence[], limited?:()=>void) {
  const query = topic.toLowerCase();
  const terms = tokenize(query).filter(term=>term.length > 1 && !/^(?:项目|工具|说明|分析|整理|提炼|工作|流程|文章|skill|agent|py|ts|js|md)$/.test(term));
  const found: (ProjectEvidence & {score:number})[] = [];
  const preferred = previous.filter(e=>e.project===project.name).map(e=>e.path.toLowerCase());
  const names = [query,...preferred].join("\n");
  for await (const file of withinLimit(project.root,names,limited)) {
    const data = await bytes(project.root,file).catch(()=>null);
    if (!data) continue;
    const prior = previous.some(e=>e.project === project.name && e.path === file);
    const hit = segment(file,data,prior ? path.basename(file).toLowerCase() : query,terms);
    if (hit) {
      if (query.includes(file.toLowerCase())) hit.score += 100;
      found.push({ ...hit, id:"", path:file, project:project.name, version:sha256Hex(data) });
    }
  }
  return found.sort((a,b)=>b.score-a.score).slice(0,3).map(({score:_, ...evidence})=>evidence);
}
