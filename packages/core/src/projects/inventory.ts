import type { CommandArgs } from "../contract/commands.ts";
import { conflict } from "../contract/errors.ts";
import type { ProjectAsset, ProjectOriginal } from "../contract/projects.ts";
import { textContent, type OriginalCatalog } from "../library/project.ts";
import type { Registered } from "../settings/projects.ts";
import { approved } from "./domain/approval.ts";
import { readProjectFile, readProjectFiles, scanProject } from "./scan.ts";
import type { createProjects } from "./service.ts";

type Origins = (project:Registered, sourceId:string)=>Promise<(type:string,path:string)=>string|undefined>;

function summary({id,type,title,description,subproject,client,version,library}:ProjectOriginal):ProjectAsset {
  return {id,type,title,description,subproject,client,version,library};
}

interface Snapshot {
  binding:string;
  items:ProjectOriginal[];
  ambiguous:Set<string>;
  identities:Map<string,string>;
  compared:Set<string>;
}
type Key = CommandArgs<"projects.original">;
type Projects = ReturnType<typeof createProjects>;
const stale = () => conflict("项目清单已失效，请刷新后重试");

function scanned(snapshot:Snapshot | undefined,binding:string,{id,version}:Key) {
  if (!snapshot || snapshot.binding!==binding) return stale();
  const item = snapshot.items.find(row=>row.id===id);
  if (!item || item.version!==version) return stale();
  return {item,snapshot};
}

type Suggestion=(binding:string,data:{type:"skill";title:string;description:string;entry:string})=>Promise<{title:string;description:string}>;

type Selected=(input:Key)=>Promise<{root:string;item:ProjectOriginal;snapshot:Snapshot}>;
async function summarize(input:Key,selected:Selected,suggest:Suggestion) {
  const {root,item,snapshot}=await selected(input);
  if(item.type!=="skill" || item.library) return conflict("只能为未收录的 Skill 生成信息");
  const entry=textContent("SKILL.md",await readProjectFile(root,item,"SKILL.md"))?.slice(0,6000);
  if(!entry?.trim()) return conflict("缺少可读的入口内容，请手动填写");
  const result=await suggest(snapshot.binding,{type:"skill",title:item.title,description:item.description.slice(0,500),entry});
  const latest=await selected(input);
  if(latest.snapshot!==snapshot || latest.root!==root || latest.item.library) return stale();
  await readProjectFile(root,item,"SKILL.md");
  return result;
}

export function withInventory(projects:Projects,binding:()=>string,library:OriginalCatalog,origins:Origins,suggest:Suggestion) {
  const snapshots = new Map<string,Snapshot>();
  async function scan({projectId}:CommandArgs<"projects.scan">) {
    const pending:Snapshot = {binding:binding(),items:[],ambiguous:new Set(),compared:new Set(),identities:new Map()};
    snapshots.set(projectId,pending);
    const project = await projects.project(projectId);
    const items = await scanProject(project.root);
    const ambiguous = await library.locate(pending.binding,items,projectId,pending.identities,
      sourceId=>origins(project,sourceId));
    await projects.project(projectId);
    if (snapshots.get(projectId)!==pending) stale();
    pending.ambiguous=ambiguous;
    pending.items=items;
    return items.map(summary);
  }

  async function selected(input:Key) {
    const match = scanned(snapshots.get(input.projectId),binding(),input);
    const {root} = await projects.project(input.projectId);
    return {root,...match};
  }

  async function selection(input:Key) {
    const {root,item,snapshot} = await selected(input);
    if (snapshot.ambiguous.has(item.id)) conflict("库中有多个同名资源，请先核对名称");
    const {projectId} = input;
    const parts = await readProjectFiles(root,item);
    const verify = async () => {
      await projects.project(projectId);
      await readProjectFiles(root,item);
      if (snapshots.get(projectId)!==snapshot) stale();
    };
    return {item,parts,identities:snapshot.identities,binding:snapshot.binding,snapshot,verify};
  }

  return {
    ...projects,scan,
    reset() {
      snapshots.clear();
      projects.reset();
    },
    async unbind(projectId:string) {
      await projects.unbind(projectId);
      snapshots.delete(projectId);
    },
    async original(input:Key) {
      const {root,item} = await selected(input);
      await readProjectFile(root,item,item.files[0].path);
      return structuredClone(item);
    },
    async file(input:CommandArgs<"projects.file">) {
      const {root,item} = await selected(input);
      const bytes = await readProjectFile(root,item,input.path);
      return {text:textContent(input.path,bytes)};
    },
    summarize:(input:Key)=>summarize(input,selected,suggest),
    async compare(input:Key) {
      const choice = await selection(input);
      const result = await library.compare(choice);
      choice.snapshot.compared.add(input.id);
      return result;
    },
    async store(input:CommandArgs<"projects.store">) {
      const choice = await selection(input);
      const {snapshot,item} = choice;
      if(input.abilityInfo && (item.type!=="skill" || item.library)) conflict("仅新收录的 Skill 可以填写中文信息");
      approved(item,snapshot.compared,input.confirmVersion);
      item.library=await library.store({...choice,abilityInfo:input.abilityInfo});
      return summary(item);
    },
  };
}
