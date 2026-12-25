import { isUtf8 } from "node:buffer";
import { readdir, realpath } from "node:fs/promises";
import path, { posix } from "node:path";
import { AppError, isAppError } from "../contract/errors.ts";
import type { ProjectOriginal } from "../contract/projects.ts";
import type { PackageType } from "../contract/resources.ts";
import { credential } from "../util/credential.ts";
import { sha256Hex } from "../util/hash.ts";
import { fileInfo } from "../vault/workspace.ts";
import { linkOriginals, projectDefinition } from "./definitions.ts";
import { bytes, excludedName } from "./evidence.ts";

interface Entry { type:PackageType; id:string; client:string; subproject:string }
const binary = /\.(?:exe|bin|appimage|dll|png|jpe?g|gif|webp|pdf)$/i;
const skip = /^(?:venv|id_rsa|id_ed25519)$|\.(?:pem|key|pfx|p12|pyc)$/i;
const changed = () => new AppError("conflict","项目原件已变化，请刷新后重试");

async function list(root:string, folder:string) {
  const location=path.resolve(root,folder);
  if (await realpath(location).catch(()=>"") !== location) return [];
  const entries=await readdir(location,{withFileTypes:true}).catch(()=>[]);
  return entries.filter(item=>!excludedName.test(item.name) && !skip.test(item.name)).sort((a,b)=>a.name.localeCompare(b.name,"en"));
}

const skillRoots=[[".harness","项目约定"],["skills","项目约定"],[".agents/skills","Codex"],[".claude/skills","Claude Code"]];
async function* skills(root:string, subproject:string):AsyncGenerator<Entry> {
  for (const [folder,client] of skillRoots) {
    const parent=posix.join(subproject,folder);
    for (const dir of await list(root,parent)) {
      if (dir.isDirectory()) yield {type:"skill",id:posix.join(parent,dir.name,"SKILL.md"),client,subproject};
    }
  }
}

const single: [string,PackageType,string,RegExp][]=[
  [".claude/agents","agent","Claude Code",/\.md$/i],
  [".codex/agents","agent","Codex",/\.toml$/i],
  ["workflows","workflow","项目工作流",/\.(?:ya?ml|json)$/i],
  ["tools","tool","项目脚本",/\.(?:exe|bin|appimage|sh|bash|bat|cmd|ps1|[cm]?js|py|rb|php)$/i],
];

async function* candidates(root:string):AsyncGenerator<Entry> {
  yield* skills(root,"");
  for (const [folder,type,label,pattern] of single) {
    for (const file of await list(root,folder)) {
      if (!file.isFile() || !pattern.test(file.name)) continue;
      const client=binary.test(file.name) ? "本地程序" : label;
      yield {type,id:folder+"/"+file.name,client,subproject:""};
    }
  }
  for (const dir of await list(root,"")) {
    if (dir.isDirectory() && dir.name!=="vendor") yield* skills(root,dir.name);
  }
}

async function* skillFiles(root:string,folder:string,prefix=""):AsyncGenerator<string> {
  for (const file of await list(root,posix.join(folder,prefix))) {
    const name=prefix+file.name;
    if (file.isDirectory()) yield* skillFiles(root,folder,name+"/");
    if (file.isFile() && name!=="SKILL.md") yield name;
  }
}

async function safeFile(root:string,file:string,complete=false) {
  const data=await bytes(root,file,binary.test(file)).catch((error:unknown)=>{
    if (complete && isAppError(error) && error.code==="bad_request") throw error;
  });
  if (!data) return;
  if (binary.test(file) && data.includes(0)) return data;
  if (credential(data.toString("utf8"))) return;
  return data;
}

async function bundle(root:string,{id,type}:Entry,complete=false) {
  const main=await safeFile(root,id,complete);
  if (!main?.length) return;
  const folder=posix.dirname(id);
  const name=posix.basename(id);
  const parts=new Map([[name,main]]);
  if (type==="skill") {
    for await (const file of skillFiles(root,folder)) {
      const data=await safeFile(root,posix.join(folder,file),complete);
      if (data) parts.set(file,data);
    }
  }
  if (/\.exe$/i.test(name)) {
    const dll=name.slice(0,-4)+".dll";
    const data=await safeFile(root,posix.join(folder,dll),complete);
    if (data) parts.set(dll,data);
  }
  const files=Array.from(parts,([part,data])=>fileInfo(part,part===name?"入口":"配套文件",data));
  return {parts,files,version:sha256Hex(JSON.stringify(files)),main};
}

function references(entry:Entry,source:Buffer) {
  const folder=posix.dirname(entry.id);
  const targets=Array.from(source.toString("utf8").matchAll(/\]\(([^()\r\n]+\/SKILL\.md)\)/g),m=>posix.join(folder,m[1]));
  return new Set(targets);
}

function mergeEntries(target:ProjectOriginal,entry:Entry,parts:Map<string,Buffer>) {
  for(const [file,bytes] of parts){
    const path=posix.join(posix.dirname(entry.id),file);
    const role=file==="SKILL.md"?"入口":"配置";
    target.entries.push(fileInfo(path,entry.client+" "+role,bytes));
  }
  target.client=target.client==="项目约定" ? entry.client : target.client+" · "+entry.client;
}

function relatedEntry(item:ProjectOriginal,entry:Entry,version:string,targets:Set<string>) {
  if(item.type!=="skill" || item.subproject!==entry.subproject) return false;
  if(posix.basename(posix.dirname(item.id))!==posix.basename(posix.dirname(entry.id)))return false;
  return item.version===version || (targets.size===1 && targets.has(item.id));
}

function combine(entry:Entry,data:NonNullable<Awaited<ReturnType<typeof bundle>>>,items:ProjectOriginal[]) {
  if (entry.type!=="skill" || entry.client==="项目约定") return false;
  const wrapper=data.files.every(f=>f.path==="SKILL.md" || /^agents\/(?:claude|openai)\.ya?ml$/i.test(f.path));
  const targets=wrapper ? references(entry,data.main) : new Set<string>();
  const target=items.find(item=>relatedEntry(item,entry,data.version,targets));
  if (!target) return false;
  const entries=targets.has(target.id)?data.parts:new Map([["SKILL.md",data.main]]);
  mergeEntries(target,entry,entries);
  return true;
}

export async function scanProject(root:string):Promise<ProjectOriginal[]> {
  const items:ProjectOriginal[]=[];
  for await (const entry of candidates(root)) {
    const data=await bundle(root,entry);
    if (!data || combine(entry,data,items)) continue;
    const {main,files,version}=data;
    if (!binary.test(entry.id) && (!isUtf8(main) || main.includes(0))) continue;
    const text=binary.test(entry.id) ? "" : main.toString("utf8");
    const definition=projectDefinition(entry.type,entry.id,text,files);
    if (definition) items.push({...entry,...definition,version,files,entries:[],related:[]});
  }
  return linkOriginals(items);
}

export async function readProjectFile(root:string,item:ProjectOriginal,name:string):Promise<Buffer> {
  const file=[...item.files,...item.entries].find(f=>f.path===name);
  if (!file) throw new AppError("bad_request","请选择项目清单内的文件");
  const data=await safeFile(root,item.entries.includes(file)?name:posix.join(posix.dirname(item.id),name));
  if (!data || sha256Hex(data)!==file.digest) throw changed();
  return data;
}

export async function readProjectFiles(root:string,item:ProjectOriginal):Promise<Map<string,Buffer>> {
  const data=await bundle(root,item,true);
  if (data?.version!==item.version) throw changed();
  for (const entry of item.entries) await readProjectFile(root,item,entry.path);
  return data.parts;
}
