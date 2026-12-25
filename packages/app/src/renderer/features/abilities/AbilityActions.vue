<script setup lang="ts">
import type { ResourceSummary, MenuItem, TreeNode } from "@sololog/core/contract";
import { ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useTimeoutFn } from "@vueuse/core";
import { ElButton } from "element-plus";
import { api, messageOf } from "../../api/index.ts";
import { askName, confirmDanger } from "../../components/confirm.ts";
import FolderRemoval from "../../components/FolderRemoval.vue";
import { folderMenu, followFolder, popup } from "../../shell/folderActions.ts";
import AbilityCreate from "../../shell/AbilityCreate.vue";
import { canArrange, displayName, fixedFile, isPackage, parentPath, pathOf, newLabel, useAbilityStore, join, type AbilityNode, type AbilityAction } from "../../stores/ability.ts";
import { inFolder } from "../../stores/resourceUtils.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import MoveDialog from "../../components/MoveDialog.vue";
import { useInstallStore } from "../../stores/install.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useProjectsStore } from "../../stores/projects.ts";
import { resourceLabels } from "../../stores/resourceUtils.ts";
import AbilityInfo from "./AbilityInfo.vue";

const ability=useAbilityStore();
const install=useInstallStore();
const projects=useProjectsStore();
const vault=useVaultStore();
const catalog=useResourcesStore();
const ui=useUiStore();
const move=ref<InstanceType<typeof MoveDialog>>();
const removal=ref<InstanceType<typeof FolderRemoval>>();
const infoTarget=shallowRef<{item?:ResourceSummary; kind:AbilityNode["kind"]}>();
const create=shallowRef<{target:AbilityNode;anchor:HTMLElement;directory:boolean}>();
const section=(node:AbilityNode)=>node.type==="section";
const route=useRoute();
const router=useRouter();
const undo=shallowRef<{text:string;restore:()=>void}>();
const expiry=useTimeoutFn(()=>{undo.value=undefined;},6800,{immediate:false});
watch(()=>catalog.binding,()=>{undo.value=undefined;});

function notice(text:string,restore:()=>void){
  undo.value={text,restore};
  expiry.start();
}
async function reversible(text:string,write:(token:string)=>Promise<unknown>){
  const binding=catalog.binding;
  const token=crypto.randomUUID();
  const query=route.query;
  await write(token);
  if(binding!==catalog.binding)return;
  const after=route.fullPath;
  notice(text,async()=>{
    try{
      if(!await ability.flush() || binding!==catalog.binding)return;
      await api.library.undoAbility.mutate({binding,token});
      await catalog.refresh();
      if(binding===catalog.binding && route.fullPath===after)await router.replace({query});
    }catch(e){ui.error(messageOf(e));}
  });
}
async function changeFolder(node:AbilityNode,action:"move"|"rename"|"keep"|"delete",next:string){
  await catalog.refresh();
  const previous=pathOf(node);
  if(next)ability.opened.add(node.kind+"/"+next);
  if(node.kind!==ability.kind || !inFolder(ability.folder,previous))return;
  const folder=action==="delete"?next:followFolder(ability.folder,previous,next);
  await router.replace({query:{...route.query,folder:folder||undefined,file:ability.key||undefined}});
}

async function deletePackage(item:ResourceSummary){
  const {binding}=catalog;
  const impact=await api.library.impact.mutate(catalog.current(item));
  const args={binding,token:impact.token};
  const info=["确认删除「"+displayName(item)+"」及全部文件吗？"];
  if(impact.links.length)info.push(impact.links.length+" 项关联可能失效。");
  if(impact.installations.length)info.push("已安装的副本会保留。");
  if(impact.public!==false)info.push(impact.public?"已上线内容需要重新发布。":"无法核实上线情况。");
  if(impact.blocked || !await confirmDanger(info.join(" "),"删除"+resourceLabels[item.type])){
    await api.library.release.mutate(args);
    if(impact.blocked)ui.error("请先解除运行依赖");
    return;
  }
  await reversible("已删除「"+displayName(item)+"」",async undoToken=>{
    await api.library.remove.mutate({...args,confirmed:true,undoToken});
    await catalog.refresh();
  });
}
async function remove(node:AbilityNode){
  const {item,kind}=node;
  const path=pathOf(node);
  if(item && !path)return deletePackage(item);
  if(item){
    const label=section(node)?"目录及其中的文件":"文件";
    if(!await confirmDanger("确认删除"+label+"「"+node.title+"」吗？","删除"+(section(node)?"目录":"文件")))return;
    return reversible("已删除「"+node.title+"」",token=>ability.change(item,{action:"remove",path},token));
  }
  const args={binding:catalog.binding,type:kind,folder:path};
  const impact=await api.library.folderImpact.query(args);
  const action=await removal.value?.choose(node.title,impact);
  if(!action)return;
  await reversible("已删除「"+node.title+"」",async undoToken=>{
    const result=await api.library.changeFolder.mutate({...args,action,version:impact.version,confirmed:true,undoToken});
    await changeFolder(node,action,result.folder);
  });
}

function destinations(node:AbilityNode){
  const root=ability.roots.find(r=>r.kind===node.kind)!;
  const inside=node.item && !isPackage(node);
  function folders(rows:AbilityNode[]):TreeNode[]{
    return rows.filter(n=>section(n)&&!n.item).map(n=>({...n,children:folders(n.children??[])}));
  }
  if(!inside)return folders(root.children!);
  function find(rows:AbilityNode[]):AbilityNode | undefined{
    for(const row of rows){
      if(row.item?.id===node.item!.id)return row;
      if(!row.item && row.children){
        const result=find(row.children);
        if(result)return result;
      }
    }
  }
  return find(root.children!)?.children??[];
}

async function relocate(node:AbilityNode,action:"move"|"rename",destination?:string){
  const {item,kind}=node;
  const path=pathOf(node);
  const current=isPackage(node)?join(item!.folder,node.title):path;
  const name=action==="rename"?await askName("名称","重命名",node.title):node.title;
  if(!name || name.includes("/") || name.includes("\\"))return;
  const parent=action==="move"?destination??await move.value?.pick({...node,type:"section",path:current},destinations(node)):parentPath(current);
  if(parent==null || join(parent,name)===current)return;
  const write=async(undoToken?:string)=>{
    if(item && path)return ability.change(item,{action:"move",path,to:join(parent,name)},undoToken);
    if(item){
      const latest=catalog.lookup(item);
      if(!latest)throw new Error("文件已变化，请刷新");
      const next=await api.library.update.mutate({...catalog.current(latest),folder:parent,undoToken});
      ability.advance(latest,next);
      await catalog.refresh();
      ability.opened.add(kind+"/"+parent);
      return;
    }
    const args={binding:catalog.binding,type:kind,folder:path,undoToken};
    const result=await api.library.changeFolder.mutate(action==="move"?{...args,action,parent}:{...args,action,name});
    await changeFolder(node,action,result.folder);
  };
  if(action==="rename")return write();
  await reversible("已移动「"+node.title+"」",write);
}

function menu(node:AbilityNode,tree:boolean):MenuItem[]{
  const choices:MenuItem[]=[];
  if(isPackage(node)||!section(node))choices.push({id:"open",label:"打开文件"});
  if(isPackage(node)||fixedFile(node)){
    choices.push({id:"install",label:node.kind==="workflow"?"在项目启用":"安装到项目"});
    choices.push({id:"edit",label:"修改中文名和用途"});
  }
  if(tree&&isPackage(node)&&node.type==="section")choices.push({id:"add",label:newLabel(node)+"…"},{id:"newSection",label:"新建子目录…"});
  if(isPackage(node)||fixedFile(node)) return [...choices,{id:"movePackage",label:"移动到…"},{id:"sep",label:"",separator:true},
    {id:"removePackage",label:"删除 "+resourceLabels[node.kind]+"…"}];
  const root=!node.item&&!node.path;
  const options=folderMenu(false).filter(entry=>(!root||entry.id==="newSection") && !(isPackage(node)&&entry.id==="rename"));
  if(section(node))options.unshift({id:"add",label:newLabel(node)+"…"});
  return [...choices,...section(node)?options:options.slice(2)];
}

async function perform({node,action,target,anchor}:AbilityAction){
  const binding=catalog.binding;
  if(!await ability.flush() || binding!==catalog.binding)return;
  const command=action==="menu"||action==="context"?await popup(menu(node,action==="context")):action;
  if(!command || binding!==catalog.binding)return;
  const item=node.item && catalog.lookup(node.item);
  if(node.item && !item)throw new Error("资料已变化，请刷新");
  if(command==="new"||command==="edit"){
    infoTarget.value={item,kind:node.kind};
    return;
  }
  if(command==="open" && item)return node.type==="article"?ability.open(node.key):ability.files(item.id);
  if(item && command==="movePackage")return relocate({...node,item,path:"",type:"section",title:displayName(item)},"move");
  if(item && command==="removePackage")return deletePackage(item);
  if(item && command==="install"){
    const projectId=projects.items.length===1?projects.items[0]!.id:"";
    await install.start({binding,projectId,client:vault.view!.settings.ai.tool,item:{...item,type:node.kind}});
    return;
  }
  if(command==="add"||command==="newSection"){
    if(anchor)create.value={target:node,anchor,directory:command==="newSection"};
    return;
  }
  if(command==="rename"||command==="move")return relocate(node,command);
  if(command==="trash")return remove({...node,item});
  if(command==="drop" && target){
    if(canArrange(node,target))return notice("已调整「"+node.title+"」的位置",ability.arrange(node,target));
    await relocate(node,"move",pathOf(target));
    ability.opened.add(target.key);
  }
}

ability.actions.on(async request=>{
  try{await perform(request);}
  catch(e){ui.error(messageOf(e));}
});
</script>

<template>
  <div
    v-if="undo"
    class="undo chrome"
    role="status"
  >
    {{ undo.text }}
    <ElButton
      text
      @click="undo.restore();undo=undefined"
    >
      撤销
    </ElButton>
  </div>
  <AbilityInfo
    v-if="infoTarget"
    :item="infoTarget.item"
    :initial-kind="infoTarget.kind"
    @close="infoTarget=undefined"
  />
  <AbilityCreate
    v-if="create"
    v-bind="create"
    @close="create=undefined"
  />
  <MoveDialog ref="move" />
  <FolderRemoval ref="removal" />
</template>

<style scoped>
.undo { position:fixed; z-index:2900; left:50%; bottom:26px; transform:translateX(-50%); display:flex; align-items:center; gap:12px; padding:6px 14px; border-radius:var(--radius); background:#24324a; box-shadow:0 6px 22px #16203220; color:white; }
.undo .el-button { color:#a6d1ff; }
</style>
