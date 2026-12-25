import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { parse as toml } from "smol-toml";
import { parse as yaml } from "yaml";
import { z } from "zod";
import type { ProjectOriginal } from "../contract/projects.ts";
import type { AgentFields, PackageType, ResourceRef } from "../contract/resources.ts";
import { emptySkill, type DraftInput, type SkillFile } from "../contract/workspace.ts";
import { projectSkill } from "../library/project.ts";
import { parseFrontMatterInner } from "../vault/frontMatter.ts";
import { splitFile } from "../vault/frontMatterEdit.ts";
import { script } from "./evidence.ts";

const word=z.string().trim().min(1);
const optionalText=z.string().trim().nullish();
const names=z.union([word.transform(s=>s.split(/[\s,]+/)),z.array(word)]).catch([]);
const role=z.object({
  name:optionalText,description:optionalText,developer_instructions:word.optional(),
  sandbox_mode:z.string().optional(),skills:names,tools:names,example:z.string().default(""),
});
const flow=z.object({
  name:word.optional(),title:word.optional(),goal:word,input:word,
  steps:z.array(z.object({executor:optionalText,action:word,output:word})).min(1),
});

function permissions(config:z.infer<typeof role>) {
  const result:AgentFields["permissions"]=[];
  const has=(...tools:string[])=>tools.some(tool=>config.tools.includes(tool));
  if (config.sandbox_mode==="read-only" || has("Read","Grep","Glob")) result.push("read");
  if (config.sandbox_mode==="workspace-write" || has("Write","Edit")) result.push("write");
  if (has("WebFetch","WebSearch")) result.push("network");
  if (has("Bash")) result.push("execute");
  return result;
}

function agent(draft:DraftInput,id:string,text:string) {
  const {body,inner}=splitFile(text);
  const isToml=/\.toml$/i.test(id);
  const config=role.parse(isToml ? toml(text) : inner ? parseFrontMatterInner(inner).fields : {});
  const instructions=word.parse(isToml?config.developer_instructions:body);
  draft.title=config.name||draft.title;
  const description=config.description||draft.title;
  draft.agent={role:description,instructions,permissions:permissions(config),example:config.example,
    dependencies:[...new Set(config.skills)].map(name=>({type:"skill",id:name}))};
  return {draft,title:draft.title,description};
}

function workflow(draft:DraftInput,text:string) {
  const {title,name,goal,input,steps}=flow.parse(yaml(text));
  draft.title=title??name??draft.title;
  draft.workflow={goal,input,steps:steps.map(({action,output})=>({executor:null,action,output}))};
  const executors=steps.map(({executor})=>executor && executor!=="人工确认" ? executor : "");
  return {draft,title:draft.title,description:goal,executors};
}

function tool(draft:DraftInput,id:string,text:string) {
  const isBinary=/\.(?:exe|bin|appimage)$/i.test(id);
  if (!isBinary && !script(id,text)) return;
  const platform=/\.(?:exe|cmd|bat|ps1)$/i.test(id) ? "Windows" : posix.extname(id).slice(1);
  const purpose=draft.title+(isBinary?" 可执行文件":" 脚本");
  draft.tool={kind:"file",purpose,url:"",platform,version:"",usage:"",output:""};
  return {draft,title:draft.title,description:purpose};
}

/** 不猜测未声明的权限或执行者。单份配置损坏不能影响其他原件。 */
export function projectDefinition(type:PackageType,id:string,text:string,files:SkillFile[]) {
  const draft:DraftInput={
    id:randomUUID(),type,title:posix.parse(id).name,body:"",folder:"",private:true,
    skill:emptySkill(),
  };
  try {
    if (type==="agent") return agent(draft,id,text);
    if (type==="workflow") return workflow(draft,text);
    if (type==="tool") return tool(draft,id,text);
    const paths=files.slice(1).map(f=>f.path);
    Object.assign(draft,projectSkill(text,paths,posix.basename(posix.dirname(id))));
    return {draft,title:draft.title,description:draft.skill.scenario};
  } catch {
    return;
  }
}

function relate(from:ProjectOriginal,to:ProjectOriginal) {
  if (from.related.some(r=>r.id===to.id)) return;
  const {id,client,description,subproject,title,type,version}=to;
  from.related.push({id,client,description,subproject,title,type,version,draftId:to.draft.id});
}

function reference(items:ProjectOriginal[],source:ProjectOriginal,name:string):ResourceRef|null {
  if (!name) return null;
  const found=items.filter(item=>item.subproject===source.subproject && item.title===name &&
    item.type!=="workflow" && (source.type!=="agent" || item.type==="skill"));
  if (found.length!==1) return null;
  const [other]=found;
  relate(source,other);
  relate(other,source);
  return {id:other.draft.id,type:other.type};
}

/** 先把项目内的声明名称解析到唯一原件。不能跨子项目，也不绑定同名的库中项。 */
export function linkOriginals(items:ProjectOriginal[]) {
  for (const item of items) {
    const {agent,workflow}=item.draft;
    if (agent) agent.dependencies=agent.dependencies.map(ref=>reference(items,item,ref.id)).filter(ref=>ref!==null);
    workflow?.steps.forEach((step,i)=>step.executor=reference(items,item,item.executors![i]));
  }
  return items;
}
