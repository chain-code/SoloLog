// RUN-01 原件的执行视图。只读已登记且摘要相符的文件，权限和依赖始终来自正式包。
import { parse as toml } from "smol-toml";
import { parse } from "yaml";
import { z } from "zod";
import type { AiTool } from "../../contract/ai.ts";
import type { ResourceDetail } from "../../contract/library.ts";
import type { WorkflowFields } from "../../contract/resources.ts";
import { invalid } from "../../contract/errors.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { packagePath } from "../../vault/locations.ts";
import type { WorkspaceFiles } from "../../vault/workspace.ts";
import { pkgDir } from "./packages.ts";

const clientFiles:Record<AiTool,string|undefined>={claude:"Claude Code",codex:"Codex",dsh:undefined};
const nonblank=z.string().trim().min(1);
const role=z.object({name:nonblank,description:nonblank,developer_instructions:nonblank});

function claude(text:string){
  const {inner,body}=splitFile(text);
  if(!inner)invalid("请保留角色名称、说明和指令");
  return {...parse(inner,{maxAliasCount:0}),developer_instructions:body};
}

export function roleInstructions(purpose:string,text:string){
  if(purpose!=="Claude Code"&&purpose!=="Codex")return;
  const data=role.safeParse(purpose==="Claude Code"?claude(text):toml(text));
  if(!data.success)invalid("请保留角色名称、说明和指令");
  return {role:data.data.description,instructions:data.data.developer_instructions};
}

// 仅提供按顺序人工核对的 set。未知操作、分支和表达式不能简化成默认步骤。
const document=z.object({dsl:z.literal("1.1.0"),name:nonblank,namespace:nonblank,version:nonblank});
const flow=z.strictObject({document,do:z.array(z.record(nonblank,z.unknown())).min(1)});
const assignment=z.strictObject({set:z.record(nonblank,z.unknown())});

function manualStep(entry:Record<string,unknown>){
  const [name]=Object.keys(entry);
  const task=assignment.safeParse(entry[name]);
  if(Object.keys(entry).length!==1||!task.success)return;
  const values=JSON.stringify(task.data.set);
  if(values==="{}"||values.replaceAll(/"\$\{\s*\.\s*\}"/g,"").includes("${"))return;
  return {executor:null,action:name+" · 人工核对 set "+values,output:"确认赋值后填写交接结果"};
}

export function openSteps(text:string):WorkflowFields["steps"]|string{
  const parsed=flow.safeParse(JSON.parse(text));
  if(!parsed.success)return "不支持此 workflow.json 结构，仅支持 Open Workflow 1.1.0 的线性 set 核对";
  const steps=[];
  for(const [i,entry] of parsed.data.do.entries()){
    const step=manualStep(entry);
    if(!step)return "不支持工作流第 "+(i+1)+" 步 "+Object.keys(entry).join("、")+"，仅支持人工核对 set";
    steps.push(step);
  }
  return steps;
}

function definition(item:ResourceDetail,client:AiTool){
  if(item.type==="workflow")return item.files.filter(f=>f.purpose==="Open Workflow");
  return item.files.filter(f=>f.purpose===clientFiles[client]);
}

export async function implementation(files:WorkspaceFiles,item:ResourceDetail,client:AiTool){
  if(item.type!=="agent"&&item.type!=="workflow")return item;
  if(!item.executionFiles)return item;
  const variants=definition(item,client);
  const missing=[...item.missing];
  const draft={...item.draft!};
  if(variants.length!==1){
    missing.push("无法确定 "+client+" 对应的唯一执行文件，请核对原件");
    return {...item,missing};
  }
  const [part]=variants;
  const dir=await packagePath(files,pkgDir(item.type,item.id));
  const text=(await files.verified(dir+"/"+part.path,part)).toString();
  if(item.type==="agent"){
    draft.agent={...draft.agent!,...roleInstructions(part.purpose,text)};
  }else{
    const steps=openSteps(text);
    if(typeof steps==="string")missing.push(steps);
    draft.workflow={...draft.workflow!,steps:typeof steps==="string"?[]:steps};
  }
  return {...item,draft,missing};
}
