import type { InstallationSource } from "../library/installation.ts";
import { conflict } from "../contract/errors.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AI_TOOLS } from "../contract/ai.ts";
import { installable, type Installed } from "../contract/install.ts";
import { same, type ResourceRef } from "../contract/resources.ts";
import type { Registered } from "../settings/projects.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { requirements, type Requirement } from "./source.ts";
import { statusOf, targetPath } from "./target.ts";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const records = z.array(z.object({
  sourceId:z.uuid(),projectId:z.uuid(),project:z.string(),location:digest,client:z.enum(AI_TOOLS),
  ref:installable,title:z.string(),version:digest,usage:z.string(),pending:z.uuid().optional(),
  items:z.array(z.object({ path:z.string().refine(targetPath),size:z.number().int().nonnegative(),digest }).strict()),
  dependencies:z.array(z.object({title:z.string(),version:digest}).strict()),
}).strict());
export type RecordEntry = z.infer<typeof records>[number];

export const location = (row: Registered) => sha256Hex(JSON.stringify([row.root,row.identity]));

export function ledger(dataDir: string) {
  const file = path.join(dataDir,"install.json");
  async function read() {
    try {
      return records.parse(JSON.parse(await readFile(file,"utf8")));
    } catch (error) {
      if (isErrno(error,"ENOENT")) return [];
      return conflict("本机安装清单异常，请先核对");
    }
  }
  const save = (rows:RecordEntry[]) => writeFileAtomic(file,JSON.stringify(records.parse(rows)));
  async function installed(sourceId: string, ref: ResourceRef) {
    const rows = (await read()).filter(row => row.sourceId === sourceId && same(row.ref,ref) && (ref.type!=="skill" || row.items.length>0));
    return [...new Set(rows.map(row=>row.project))];
  }
  async function detach(projectId: string) {
    const rows = await read();
    const keep = rows.filter(row=>row.projectId !== projectId || row.items.length);
    if (rows.length !== keep.length) await save(keep);
  }
  return {read,save,installed,detach};
}

export function active(rows: RecordEntry[], project: Registered, sourceId: string) {
  const id = location(project);
  return rows.filter(row=>row.sourceId===sourceId && row.location===id && (row.items.length || row.projectId===project.id));
}

function dependencyCopy(entries:RecordEntry[],client:Installed["client"],item:Requirement){
  const prefix=client==="claude"?".claude/skills/":".agents/skills/";
  return entries.find(row=>row.items.some(file=>file.path.startsWith(prefix)) && same(row.ref,item.ref) && row.version===item.version);
}

export async function checkSkills(entries: RecordEntry[], project: Registered, client: Installed["client"], required: Requirement[]) {
  if(client==="dsh")return;
  for (const item of required) {
    if (item.problem || item.ref.type !== "skill") continue;
    const match = dependencyCopy(entries,client,item);
    if (!match || await statusOf(project.root,match.items) !== "installed") {
      item.problem = "请先在该项目中核对并安装依赖 Skill："+item.title;
    }
  }
}

function readiness(entry: RecordEntry, source: Installed["source"], dependencies: Requirement[]): Pick<Installed,"source"|"ready"|"dependencies"> {
  const problems = dependencies.filter(item=>item.problem).map(item=>item.problem);
  const uncertain = entry.pending || source !== "current" || entry.dependencies.length;
  return {
    source,ready:problems.length ? "missing" : uncertain ? "unknown" : "ready",
    dependencies:[...entry.dependencies.map(item=>item.title),...problems],
  };
}

async function skillChecks(root:string,items:RecordEntry["items"]){
  const sides=[["Codex",".agents/skills/"],["Claude Code",".claude/skills/"]];
  return Promise.all(sides.map(async ([name,dir])=>{
    const files=items.filter(file=>file.path.startsWith(dir));
    const entry=files.find(file=>file.path.endsWith("/SKILL.md"))?.path;
    return {name,entry:entry??"",files:entry?await statusOf(root,files):"missing" as const};
  }));
}

function sourceState(current:{version:string}|undefined,version:string) {
  return !current ? "removed" : current.version===version ? "current" : "changed";
}

export async function verifyRecord(files: InstallationSource, project: Registered, entries: RecordEntry[], entry: RecordEntry): Promise<Installed> {
  const actual = await statusOf(project.root,entry.items);
  if (entry.pending && actual === "installed") delete entry.pending;
  entry.project = project.name;
  entry.projectId = project.id;
  const state = entry.pending ? "unknown" : actual;
  const {ref,title,version,client,usage,items} = entry;
  const current = await files.original(ref).catch(()=>undefined);
  const source = sourceState(current,version);
  const dependencies = current ? await requirements(files,current) : [];
  if (items.length) await checkSkills(entries,project,client,dependencies);
  const clients=ref.type==="skill"?await skillChecks(project.root,items):undefined;
  return {
    clients,projectId:project.id,ref,title,version,client,usage,mode:items.length?"files":"local",paths:items.map(item=>item.path),
    files:state,recognized:"unknown",...readiness(entry,source,dependencies),
  };
}
