import type { AiTool, Installed, InstallPlan, ResourceSummary } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, messageOf } from "../api/index.ts";

type Kind = "skill" | "agent" | "workflow";
type Summary = Pick<ResourceSummary,"type"|"id"|"version"|"title"|"folder"> & Partial<Pick<ResourceSummary,"description"|"abilityInfo">>;
type Item = Summary & { type:Kind };
export interface Filter { type?:Kind; query:string }
interface Target { binding:string; projectId:string; client:AiTool; item?:Item; filter?:Filter }

const types: Record<string,Kind> = { skill:"skill",技能:"skill",agent:"agent",工作流:"workflow" };
const project = "(?:(?:这个|当前|本)?项目)";

/** 只识别指向安装或启用的请求，普通提炼问题不交给安装器。 */
export function installIntent(question:string): Filter | undefined {
  const direct = question.match(new RegExp("^(?:请)?(?:(?:给|为|在)"+project+")?(?:安装|启用)(.*)$"));
  const reverse = question.match(new RegExp("^(?:请)?把(.+?)(?:安装到|启用到)"+project+"$"));
  if (direct) return namedResource(direct[1]);
  if (reverse) return namedResource(reverse[1]);
}

function namedResource(request:string): Filter {
  const value = request.trim().replace(/^已有资源$/,"");
  const label = value.match(/^(skill|agent|工作流|技能)\s+|\s*(skill|agent|工作流|技能)$/i);
  const type = label ? types[label[0].trim().toLowerCase()] : undefined;
  const query = label ? value.replace(label[0],"").trim() : value;
  return { type, query:query.replace(/^[「“"]|[」”"]$/g,"") };
}

export function choices<T extends Summary>(items:T[], {type,query}:Filter): Array<T & {type:Kind}> {
  const term = query.trim().toLowerCase();
  return items.filter((item):item is T & {type:Kind} => {
    if (!item.version || !["skill","agent","workflow"].includes(item.type)) return false;
    if (type && item.type !== type) return false;
    return [item.title,item.folder,item.description,item.abilityInfo?.title,item.abilityInfo?.description].some(value=>value?.toLowerCase().includes(term));
  });
}

/** PROJ-04～06。一次只展示一个计划。客户端和目标变化时废弃旧票据。 */
export const useInstallStore = defineStore("install",()=>{
  const target = ref<Target>();
  const plan = ref<InstallPlan>();
  const result = ref<Installed>();
  const problem = ref("");
  const loading = ref(false);
  const completed = ref("");
  const saving = ref(false);
  const inventory = ref(false);
  const rows = ref<Installed[]>([]);
  const listError = ref("");
  const canConfirm = computed(()=>!!plan.value && !plan.value.already && !plan.value.blocked.length && !saving.value);
  let generation = 0;
  let listing = 0;

  function cancel(ticket:string) {
    void api.install.cancel.mutate({ticket}).catch(()=>{ /* 新请求和换库也会使旧票据失效 */ });
  }
  function close() {
    generation++;
    if (plan.value) cancel(plan.value.ticket);
    target.value = plan.value = result.value = undefined;
    loading.value = saving.value = inventory.value = false;
    problem.value = "";
  }
  async function refresh(binding:string,projectId:string) {
    const current = ++listing;
    listError.value = "";
    rows.value = [];
    if (!binding || !projectId) return;
    try {
      const list = await api.install.list.query({binding,projectId});
      if (current === listing) rows.value = list;
    } catch (error) {
      if (current === listing) listError.value = messageOf(error);
    }
  }
  async function recheck(){
    const selected=target.value;
    const original=result.value;
    if(!selected || !original || loading.value || saving.value)return;
    const current=generation;
    loading.value=true;
    try{
      await refresh(selected.binding,selected.projectId);
      if(current!==generation)return;
      const latest=rows.value.find(r=>r.ref.id===original.ref.id && r.ref.type===original.ref.type && r.client===original.client);
      if(!latest)throw new Error(listError.value || "没有找到安装记录，请重新打开项目");
      result.value=latest;
      return latest;
    }finally{
      if(current===generation)loading.value=false;
    }
  }
  async function start(next:Target, showInventory = false) {
    if (saving.value) return;
    close();
    target.value = next;
    inventory.value = showInventory;
    const {binding,projectId,item,client} = next;
    if (showInventory) return refresh(binding,projectId);
    if (!projectId || !item) return;
    const current = generation;
    loading.value = true;
    try {
      const reply = await api.install.plan.mutate({binding,projectId,client,ref:{type:item.type,id:item.id}});
      if (current === generation) plan.value = reply;
      else cancel(reply.ticket);
    } catch (error) {
      if (current === generation) problem.value = messageOf(error);
    } finally {
      if (current === generation) loading.value = false;
    }
  }
  async function confirm() {
    if (!plan.value || !target.value || !canConfirm.value) return;
    const {binding,projectId} = target.value;
    const {ticket} = plan.value;
    const current = generation;
    saving.value = true;
    plan.value = undefined;
    try {
      const receipt = await api.install.confirm.mutate({ticket,confirmed:true});
      if (current !== generation) return;
      result.value = receipt;
      completed.value=ticket;
      await refresh(binding,projectId);
    } catch (error) {
      if (current === generation) problem.value = messageOf(error);
    } finally {
      if (current === generation) saving.value = false;
    }
  }
  return { completed,recheck,target,plan,result,loading,saving,problem,canConfirm,rows,listError,inventory,refresh,close,start,confirm };
});
