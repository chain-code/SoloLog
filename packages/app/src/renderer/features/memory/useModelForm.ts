import { memoryProfile,modelEndpoint } from "@sololog/core/contract";
import { computed,ref,watch } from "vue";
import { api,messageOf } from "../../api/index.ts";
import { useMemoryStore } from "../../stores/memory.ts";
import { useUiStore } from "../../stores/ui.ts";

type Store=ReturnType<typeof useMemoryStore>;
type Profile=NonNullable<NonNullable<Store["status"]>["models"]>["profiles"][number];

function findProfile(profiles:Profile[],id:string):Profile{
  return profiles.find(p=>p.id===id)??{id:"",name:"",url:"",model:"",local:false,key:false,tested:undefined};
}

function useProfile(profiles:Profile[]){
  const current=profiles[0];
  const draft=ref({...current});
  const original=computed(()=>findProfile(profiles,draft.value.id));
  const dest=computed(()=>modelEndpoint(draft.value.url));
  const same=computed(()=>dest.value?.base===original.value.url);
  const replacing=ref(false);
  const dirty=computed(()=>!same.value || draft.value.model!==original.value.model || replacing.value);
  const mustApply=computed(()=>dirty.value || draft.value.id!==current.id);
  const validName=computed(()=>!!draft.value.name.trim() && !profiles.some(p=>p.id!==draft.value.id && p.name===draft.value.name.trim()));
  return {draft,original,dest,same,replacing,dirty,mustApply,validName};
}

type ProfileForm=ReturnType<typeof useProfile>;

function useToken({dest,same,replacing,original}:ProfileForm){
  const secret=ref("");
  const local=computed(()=>!!dest.value?.local);
  const stored=computed(()=>same.value && original.value.key && !replacing.value);
  const keyReady=computed(()=>local.value || stored.value || !!secret.value.trim());
  const token=computed(()=>stored.value || local.value?undefined:secret.value.trim());
  return {secret,local,stored,keyReady,token};
}

function processingSummary(dest:ReturnType<typeof modelEndpoint>){
  if(dest?.local) return "本机处理，记忆保存在原数据卷。";
  return "应用后，待处理的对话会发送至 "+(dest?.host??"所选服务")+"。";
}

function hint({draft,dest,same,validName}:ProfileForm,keyReady:boolean){
  if(!dest.value) return "请填写 HTTPS 服务地址，地址中不要附带令牌或查询参数。";
  if(!keyReady) return same.value?"请输入新令牌。":"请输入该地址的令牌，原令牌不会发送到新地址。";
  if(!validName.value) return "请输入不重复的配置名称。";
  if(!memoryProfile.shape.model.safeParse(draft.value.model).success) return "请获取模型列表或输入有效的模型 ID。";
  return "";
}

function useDraft(profiles:Profile[]){
  const profile=useProfile(profiles);
  const credential=useToken(profile);
  const {draft,dest,same,original,replacing}=profile;
  const {secret,keyReady,token}=credential;
  const summary=computed(()=>processingSummary(dest.value));
  const prompt=computed(()=>hint(profile,keyReady.value));
  const list=ref<Awaited<ReturnType<typeof api.memory.models.mutate>>>([]);
  function replaceKey(on:boolean){
    replacing.value=on;
    secret.value="";
    list.value=[];
  }
  function load(id:string){
    draft.value={...findProfile(profiles,id)};
    replaceKey(false);
  }
  function changeUrl(value:string){
    const was=dest.value?.base;
    draft.value.url=value;
    if(was===dest.value?.base) return;
    replaceKey(false);
    draft.value.model=same.value?original.value.model:"";
  }
  function target(instance:string){
    return {instance,id:draft.value.id||undefined,url:draft.value.url,token:token.value};
  }
  return {...profile,...credential,summary,prompt,list,load,changeUrl,replaceKey,target};
}

type Draft=ReturnType<typeof useDraft>;

function useVerification(memory:Store,form:Draft){
  const status=ref(""), failure=ref(""), ticket=ref("");
  const busy=ref<""|"test"|"refresh"|"apply">("");
  const locked=computed(()=>!!busy.value || memory.progress.busy || memory.loading);
  const verified=computed(()=>!!ticket.value);
  const canFetch=computed(()=>!!form.dest.value && form.keyReady.value && !locked.value);
  const canTest=computed(()=>canFetch.value && !form.prompt.value);
  const canApply=computed(()=>canTest.value && verified.value && form.mustApply.value);
  function invalidate(){
    ticket.value="";
    failure.value="";
    status.value="";
  }
  watch([form.draft,form.secret,form.replacing],invalidate,{deep:true,flush:"sync"});
  async function execute(action:typeof busy.value,fn:()=>Promise<void>){
    busy.value=action;
    invalidate();
    try{await fn();}
    catch(e){failure.value=messageOf(e);}
    finally{busy.value="";}
  }
  return {status,failure,ticket,busy,locked,verified,canFetch,canTest,canApply,execute};
}

/** 只在引导部署就绪时挂载。容器 ID 改变后重新建立表单。 */
export function useModelForm(){
  const memory=useMemoryStore();
  const ui=useUiStore();
  const instance=memory.instance;
  const models=memory.status!.models!;
  const form=useDraft(models.profiles);
  const checks=useVerification(memory,form);
  const {list,draft,target,secret}=form;
  const {canFetch,canTest,canApply,execute,status,ticket}=checks;
  async function refreshModels(){
    if(!canFetch.value) return;
    await execute("refresh",async()=>{
      list.value=await api.memory.models.mutate(target(instance));
      if(!list.value.some(m=>m.id===draft.value.model)) draft.value.model=list.value[0].id;
      status.value="已获取 "+list.value.length+" 个文本模型，可搜索或手动输入模型 ID。";
    });
  }
  async function validate(){
    if(!canTest.value) return;
    await execute("test",async()=>{
      const {name,model}=draft.value;
      const result=await api.memory.testModel.mutate({...target(instance),name:name.trim(),model:model.trim()});
      ticket.value=result.ticket;
      status.value="测试通过 · 结构化输出、提取与召回均正常";
    });
  }
  async function apply(){
    if(!canApply.value) return;
    const input={instance,ticket:ticket.value,confirmed:true} as const;
    await execute("apply",async()=>{
      if(!await memory.flush()) throw Error("请先保存正在编辑的记忆");
      try{
        const {retired}=await api.memory.applyModel.mutate(input);
        secret.value="";
        ui.success(retired?"已切换记忆模型，原有记忆和数据卷保持不变":"已切换，旧容器未能移除，请在 Docker 核对");
      }finally{await memory.refresh(true);}
    });
  }

  return {...form,...checks,profiles:models.profiles,current:computed(()=>models.profiles[0]),active:computed(()=>models.active),refreshModels,validate,apply};
}
