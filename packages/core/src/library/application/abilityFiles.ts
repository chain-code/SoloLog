// CAP-01、RES-09 能力库文件模板与包内编辑。归档、版本核对和历史沿用资料库事务。
import { randomUUID } from "node:crypto";
import { openSteps, roleInstructions } from "../catalog/implementation.ts";
import { stringify as toml } from "smol-toml";
import { parse, stringify } from "yaml";
import type { CommandArgs } from "../../contract/commands.ts";
import type { AbilityChange } from "../../contract/library.ts";
import { agentSchema, workflowSchema } from "../../contract/resources.ts";
import { emptySkill, nativeFiles, type DraftInput } from "../../contract/workspace.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { commit } from "../../vault/transaction.ts";
import { fileInfo, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { checkName, folded, packagePlan, readPackage } from "../catalog/packages.ts";
import { destination } from "../catalog/records.ts";
import { textContent } from "../history/service.ts";
import { archiveReceipts, source } from "./changes.ts";

type Create = CommandArgs<"library.createAbility">;
type Parts = Map<string,{purpose:string;bytes:Buffer}>;

function entry(name:string, description:string, body:string) {
  return "---\n"+stringify({name,description},{lineWidth:0})+"---\n\n"+body+"\n";
}

function identifier({type,id,title}:DraftInput){
  const slug=title.normalize("NFKD").replace(/[\u0300-\u036f]/g,"").replace(/([a-z0-9])([A-Z])/g,"$1-$2")
    .toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,63).replace(/^-|-$/g,"");
  return slug||type+"-"+id.slice(0,8);
}

function renamedFlow(text:string,old:string,next:string,before:string,title:string){
  const flow=JSON.parse(text);
  if(flow?.document?.name!==old)return text;
  flow.document.name=next;
  if(flow.document.title===before)flow.document.title=title;
  return JSON.stringify(flow,null,2);
}

// 仅跟随模板名，用户自行定过的文件名、正文和额外字段保持不动。
function renamedAgent(text:string,old:string,next:string){
  return text.replace(/^(name: |name = ")([a-z0-9-]+)("?)$/m,
    (line,start,value,end)=>value===old?start+next+end:line);
}

export function renameAbility(draft:DraftInput,title:string,parts:Parts,dirs:Set<string>){
  const before=draft.title;
  const old=identifier(draft);
  draft.title=title;
  const next=identifier(draft);
  if(draft.type==="skill"){
    const original={...draft,title:before};
    const renamed={...draft};
    template(original);
    template(renamed);
    if(draft.body.startsWith(original.body))draft.body=renamed.body+draft.body.slice(original.body.length);
    return;
  }
  renameEntries(parts,dirs,draft,old,next,before);
}

function renameEntries(parts:Parts,dirs:Set<string>,draft:DraftInput,old:string,next:string,before:string){
  const { title }=draft;
  for(const [path,file] of [...parts]){
    if(file.purpose==="Open Workflow" && path==="workflow.json"){
      file.bytes=Buffer.from(renamedFlow(file.bytes.toString(),old,next,before,title));
    }
    if(file.purpose!=="Claude Code" && file.purpose!=="Codex")continue;
    const suffix=file.purpose==="Claude Code"?".md":".toml";
    if(path!==old+suffix)continue;
    file.bytes=Buffer.from(renamedAgent(file.bytes.toString(),old,next));
    if(old!==next)editFiles(parts,dirs,draft,{action:"move",path,to:next+suffix});
  }
}

function template(draft:DraftInput) {
  const {id,title,type}=draft;
  const description="当用户明确要求「"+title+"」时使用。";
  // 资料库按稳定身份存储。Skill 文件头和真实父目录同名，展示名独立保留。
  if(type==="skill"){
    draft.body=entry(id,description,"# "+title+"\n\n## 执行步骤\n");
    return [];
  }
  const name=identifier(draft);
  if(type==="agent"){
    const instructions="# "+title+"\n\n你负责「"+title+"」。根据提供的材料完成任务，说明结果和待确认事项。";
    draft.agent={role:description,instructions,permissions:[],dependencies:[],example:""};
    return [
      {key:name+".md",data:entry(name,description,instructions),purpose:"Claude Code"},
      {key:name+".toml",data:toml({name,description,developer_instructions:instructions}),purpose:"Codex"},
    ];
  }
  const flow={document:{dsl:"1.1.0",namespace:"default",name,version:"1.0.0",title},do:[{initialize:{set:{input:"${ . }"}}}]};
  draft.workflow={goal:title,input:"工作流输入",steps:workflowSteps(JSON.stringify(flow))};
  return [{key:"workflow.json",data:JSON.stringify(flow,null,2),purpose:"Open Workflow"}];
}

/** 直接生成私有包和同一份归档回执，不创建中间待办。 */
export async function createAbility(files:WorkspaceFiles,journal:string,{type,title,folder,description}:Create){
  const sourceId=await source(files);
  const id=randomUUID();
  const draft:DraftInput={id,type,title,folder,private:true,body:"",skill:emptySkill()};
  relativeName(title);
  if(title.includes("/"))invalid("请填写单个名称");
  await destination(files,draft);
  await checkName(files,draft);
  const attachments=template(draft);
  const infos=attachments.map(f=>fileInfo(f.key,f.purpose,Buffer.from(f.data)));
  const additions=packagePlan(draft,infos,attachments,{
    original:type==="skill"?title:undefined,
    abilityInfo:description===undefined?undefined:{title,description},
  });
  additions.push(...archiveReceipts(id,id,type));
  await commit(files,journal,sourceId,id,additions,[]);
  return readPackage(files,type,id);
}

function configuration(text:string){
  const data=parse(text,{maxAliasCount:0});
  if(!data || typeof data!=="object" || typeof data.title!=="string" || !data.title.trim())invalid("请保留定义中的名称");
  return data;
}

function validHeader(fields:Record<string,unknown>){
  return typeof fields?.name==="string" && fields.name.trim() && typeof fields.description==="string" && fields.description.trim();
}

function writeSkill(draft:DraftInput,text:string){
    const {inner}=splitFile(text);
    const fields=inner && parse(inner,{maxAliasCount:0});
    if(!validHeader(fields))invalid("请保留 SKILL.md 的 name 和 description");
    if(draft.body.startsWith("---\nname: "+draft.id+"\n") && fields.name!==draft.id)invalid("SKILL.md 的 name 需与所在目录一致");
    draft.body=text;
}

function writeNative(draft:DraftInput,path:string,text:string){
  if(path==="SKILL.md")return writeSkill(draft,text);
  if(path==="instructions.md" && draft.agent){
    draft.agent.instructions=text;
  }else{
    const {title,...data}=configuration(text);
    if(title!==draft.title)invalid("请在目录中重命名");
    if(draft.agent)draft.agent=agentSchema.parse({...data,instructions:draft.agent.instructions});
    else draft.workflow=workflowSchema.parse(data);
  }
}

function checkJson(path:string,text:string){
  if(!/\.json$/i.test(path))return;
  try{ JSON.parse(text); }catch{ invalid("JSON 格式有误"); }
}

function writePart(parts:Parts,draft:DraftInput,path:string,text:string){
  const file=parts.get(path);
  if(!file || textContent(path,file.bytes)===undefined)invalid("请选择可编辑的文本文件");
  checkJson(path,text);
  if(draft.agent)roleInstructions(file.purpose,text);
  if(draft.workflow&&file.purpose==="Open Workflow")draft.workflow.steps=workflowSteps(text);
  file.bytes=Buffer.from(text);
}

function workflowSteps(text:string){
  const steps=openSteps(text);
  return typeof steps==="string"?[{executor:null,action:steps,output:"请修正 workflow.json"}]:steps;
}

const under=(entry:string,path:string)=>entry===path || entry.startsWith(path+"/");

function available(path:string,entries:string[],files:string[]){
  const target=folded(relativeName(path));
  if(entries.some(key=>under(folded(key),target)) || files.some(key=>under(target,folded(key))))invalid("已有同名文件或目录");
}

function names(parts:Parts,dirs:Set<string>,draft:DraftInput){
  const files=[...parts.keys(),...nativeFiles[draft.type]];
  return {files,entries:[...files,...dirs]};
}

function relocate(parts:Parts,dirs:Set<string>,path:string,to?:string){
  const rename=(key:string)=>to+key.slice(path.length);
  let found=false;
  for(const [key,part] of [...parts]){
    if(!under(key,path))continue;
    found=true;
    if(to)checkJson(rename(key),part.bytes.toString("utf8"));
    parts.delete(key);
    if(to)parts.set(rename(key),part);
  }
  for(const dir of [...dirs]){
    if(!under(dir,path))continue;
    found=true;
    dirs.delete(dir);
    if(to)dirs.add(rename(dir));
  }
  if(!found)invalid("文件或目录已变化");
}

/** 包内修改只作用于已验证的快照，禁止从外部传入磁盘路径。 */
export function editFiles(parts:Parts,dirs:Set<string>,draft:DraftInput,change:AbilityChange){
  if(draft.type==="tool" || draft.type==="article")invalid("请选择能力文件");
  const path=relativeName(change.path);
  const {entries,files}=names(parts,dirs,draft);
  if(nativeFiles[draft.type].includes(path)){
    if(change.action!=="write")invalid("不能删除或移动必需入口");
    return writeNative(draft,path,change.text);
  }
  if(change.action==="write")return writePart(parts,draft,path,change.text);
  changePath(parts,dirs,change,entries,files);
}

function changePath(parts:Parts,dirs:Set<string>,change:Exclude<AbilityChange,{action:"write"}>,entries:string[],files:string[]){
  const {path}=change;
  switch(change.action){
    case "create":
      available(path,entries,files);
      parts.set(path,{purpose:"配套文件",bytes:Buffer.from(/\.json$/i.test(path)?"{}":"")});
      break;
    case "mkdir":
      available(path,entries,files);
      dirs.add(path);
      break;
    case "move":
      if(under(folded(change.to),folded(path)))invalid("不能移入自身");
      available(change.to,entries,files);
      return relocate(parts,dirs,path,change.to);
    case "remove":return relocate(parts,dirs,path);
  }
}
