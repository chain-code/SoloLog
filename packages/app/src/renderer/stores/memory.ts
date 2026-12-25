import type { MemoryDeploy, MemoryProgress } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref, shallowRef } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useUiStore } from "./ui.ts";

export const memoryTime=(at:string)=>at && !Number.isNaN(Date.parse(at))
  ?new Date(at).toLocaleString("zh-CN",{month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"}):"—";
export const useMemoryStore=defineStore("memory",()=>{
  const ui=useUiStore();
  const status=shallowRef<Awaited<ReturnType<typeof api.memory.status.query>>>();
  const progress=ref<MemoryProgress>({busy:false,stage:""});
  const ready=computed(()=>status.value?.state==="ready");
  const instance=computed(()=>status.value?.instance??"");
  const loading=ref(false);
  const deployment=ref<{plan:MemoryDeploy; pending:boolean; error:string}>();
  const nextBank=ref("");
  const choosing=ref(false);
  const uploading=ref(false);
  const dirty=ref(false);
  const problem=ref("");
  let flushEditor:(()=>Promise<boolean>)|undefined;
  let generation=0;
  const modelGuard=shallowRef<()=>Promise<boolean>>();
  const modelOpen=computed(()=>!!modelGuard.value);
  function guardModel(fn?:()=>Promise<boolean>){modelGuard.value=fn;}
  const leaveModel=async()=>!modelGuard.value || await modelGuard.value();

  async function refresh(scan=false){
    const key=++generation;
    loading.value=true;
    problem.value="";
    try {
      const result=await (scan?api.memory.inspect.query():api.memory.status.query());
      if(key===generation) {
        status.value=result;
        progress.value=result.progress;
      }
    } catch(e){
      if(key===generation) problem.value=messageOf(e);
    } finally {if(key===generation) loading.value=false;}
  }
  async function deploy(plan:MemoryDeploy){
    if(deployment.value?.pending) return;
    deployment.value={plan,pending:true,error:""};
    const attempt=deployment.value;
    try {
      if(!await flush()) return;
      await api.memory.deploy.mutate({...plan});
      deployment.value=undefined;
      ui.success("已部署并接入");
    } catch(e){
      attempt.error=messageOf(e);
      ui.error(attempt.error);
    } finally {
      attempt.pending=false;
      await refresh(true);
    }
  }
  function connect(){
    const stream=api.memory.onEvent.subscribe(undefined,{
      onData(event){progress.value=event;},
      onError:err=>ui.error(messageOf(err)),
    });
    return ()=>stream.unsubscribe();
  }
  function external(url:string){
    void api.shell.openExternal.mutate({url}).catch((e:unknown)=>ui.error(messageOf(e)));
  }
  function register(fn?:()=>Promise<boolean>){flushEditor=fn;}
  const flush=async()=>!dirty.value || !!await flushEditor?.();
  return {modelOpen,guardModel,leaveModel,status,instance,progress,ready,loading,deployment,deploy,problem,nextBank,choosing,uploading,dirty,connect,refresh,register,flush,external};
});
