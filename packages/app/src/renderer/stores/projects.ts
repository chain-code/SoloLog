import type {
  AiEffort, LocalProject, PackageType, ProjectAsset, ProjectEvent, ProjectPlan, ProjectReceipt, ProjectTurn,
} from "@sololog/core/contract";
import { defineStore } from "pinia";
import { ref } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useUiStore } from "./ui.ts";

interface Conversation {
  inventory: ProjectAsset[];
  question: string;
  stage?: ProjectEvent["stage"];
  pending?: ProjectPlan;
  turns: (ProjectTurn & { local?: boolean })[];
  receipts: Record<string,ProjectReceipt>;
  effort?: AiEffort;
  model?: string;
  origin: Record<string,boolean>;
  problem?: string;
}

export interface ProjectFilter { type:PackageType; query:string }
export function projectGroups(rows:ProjectAsset[],sub=false) {
  const groups:Record<PackageType,ProjectAsset[]>={skill:[],agent:[],workflow:[],tool:[]};
  for (const row of rows) {
    if (!!row.subproject===sub) groups[row.type].push(row);
  }
  return groups;
}
export const projectKinds={
  skill:{label:"Skills",title:"Skills",icon:"Blocks"},
  agent:{label:"Agents",title:"Agents",icon:"Bot"},
  workflow:{label:"工作流",title:"工作流",icon:"Workflow"},
  tool:{label:"工具",title:"工具库",icon:"SquareTerminal"},
} as const;
export interface ProjectSummary { title:string; description:string; files:{path:string}[] }
const extraction=/分析|提炼|生成|整理|总结|蒸馏/;

export function projectSummary(question:string,item?:ProjectSummary) {
  if (!item || extraction.test(question) || !/这个|当前|说明|作用|用途|组成文件|依赖/.test(question)) return;
  const files=item.files.map(file=>file.path).join("、");
  return item.title+" · "+item.description+(files ? "\n组成文件 · "+files : "");
}

/** PROJ-07 查找当前清单无需发送项目材料。保留完整的提炼和分析请求。 */
export function projectLookup(question:string, rows:readonly Pick<ProjectAsset,"title"|"type">[]):ProjectFilter | undefined {
  if (!/查找|找|查看|列出|有哪些|已安装|搜索/.test(question) || extraction.test(question)) return;
  const text=question.toLowerCase();
  const named=rows.filter(row=>text.includes(row.title.toLowerCase())).sort((a,b)=>b.title.length-a.title.length)[0];
  if (named) return {type:named.type,query:named.title};
  const kinds:Record<string,PackageType>={skill:"skill",技能:"skill",agent:"agent",角色:"agent",工作流:"workflow",工具:"tool"};
  const label=Object.keys(kinds).find(name=>text.includes(name));
  if (label) return {type:kinds[label]!,query:""};
}

/** 对话、原始出处和本次档位只保留在本机窗口内，不写入资料库。 */
export const useProjectsStore = defineStore("projects", () => {
  const items = ref<(LocalProject & {path:string})[]>([]);
  const removeId = ref("");
  const conversations = ref<Record<string,Conversation>>({});
  const ui = useUiStore();

  async function refresh() {
    try {
      items.value = await api.projects.list.query();
    } catch (error) {
      ui.error(messageOf(error));
    }
  }

  function connect() {
    const stream = api.projects.onEvent.subscribe(undefined,{
      onData(event) {
        const {projectId,stage} = event as ProjectEvent;
        const chat = conversations.value[projectId];
        if (chat?.stage) chat.stage = stage;
      },
    });
    return () => stream.unsubscribe();
  }

  function conversation(id: string) {
    conversations.value[id] ??= { inventory:[], question:"", turns:[], receipts:{}, origin:{} };
    return conversations.value[id]!;
  }

  function reset() {
    conversations.value = {};
  }

  function forget(id:string) {
    items.value = items.value.filter(row=>row.id!==id);
    delete conversations.value[id];
  }

  return {items,removeId,connect,refresh,conversation,reset,forget};
});
