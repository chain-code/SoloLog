// CAP-01 目录和正文共享当前文件。只在资料库绑定有效时接受读取、保存结果。
import { ABILITY_TYPES, abilityFileNames, nativeFiles, type AbilityChange, type ResourceSummary, type TreeNode } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { createEventHook } from "@vueuse/core";
import { computed, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, messageOf } from "../api/index.ts";
import { inFolder, resourceLabels } from "./resourceUtils.ts";
import { useResourcesStore } from "./resources.ts";
import { useUiStore } from "./ui.ts";
import { collectAncestorKeys, folderPaths } from "./treeUtils.ts";

export type Kind = typeof ABILITY_TYPES[number];
export interface AbilityNode extends TreeNode {
  kind:Kind;
  item?:ResourceSummary;
  children?:AbilityNode[];
}
export const kinds={ skill:"Skills",agent:"Agents",workflow:"工作流" };
export const displayName=(item:ResourceSummary)=>item.abilityInfo?item.abilityInfo.title:item.title;
export const purpose=(item:ResourceSummary)=>item.abilityInfo?.description??item.description;
export const pathOf=(node:AbilityNode)=>node.type==="section"?node.path!:node.key.slice(node.item!.id.length+1);
export const parentPath=(path:string)=>path.split("/").slice(0,-1).join("/");
export const isPackage=(node:AbilityNode)=>!!node.item && !pathOf(node);
export function fixedFile(node:AbilityNode){
  if(node.type!=="article")return false;
  const path=pathOf(node);
  return nativeFiles[node.kind].includes(path) || node.item!.executionFiles?.includes(path)===true;
}
export function movable(node:AbilityNode){
  return !!(node.item||node.path) && !fixedFile(node);
}
function canMoveInto(path:string,parent:string){
  return parentPath(path)!==parent && !inFolder(parent,path);
}
export function canDrop(node:AbilityNode,target:AbilityNode){
  if(!movable(node)||node.kind!==target.kind||target.type!=="section")return false;
  const parent=pathOf(target);
  if(isPackage(node))return !target.item && node.item!.folder!==parent;
  if(node.item?.id!==target.item?.id)return false;
  return canMoveInto(pathOf(node),parent);
}
export function canArrange(node:AbilityNode,target:AbilityNode){
  if(node.key===target.key || node.kind!==target.kind)return false;
  if(isPackage(node)&&isPackage(target))return node.item!.folder===target.item!.folder;
  return siblingFiles(node,target);
}
function siblingFiles(node:AbilityNode,target:AbilityNode){
  return node.type==="article" && target.type==="article" && node.item!.id===target.item!.id
    && !fixedFile(node) && !fixedFile(target) && parentPath(pathOf(node))===parentPath(pathOf(target));
}
export type AbilityAction={node:AbilityNode;action:"install"|"menu"|"context"|"trash"|"drop"|"edit"|"new";target?:AbilityNode;anchor?:HTMLElement};
export const join=(dir:string,file:string)=>dir?dir+"/"+file:file;
export const fileKey=(id:string,path:string)=>id+"/"+path;
export function newLabel(node:AbilityNode){
  if(node.item)return "新建文件";
  return node.kind==="workflow"?"新建工作流":"新建 "+resourceLabels[node.kind];
}

function section(kind:Kind,path:string,title:string,item?:ResourceSummary):AbilityNode{
  return {kind,item,path,title,type:"section",key:(item?.id??kind)+"/"+path,children:[]};
}

function directory(root:AbilityNode, path:string){
  let node=root;
  for(const part of folderPaths(path).filter(Boolean)){
    let child=node.children!.find(c=>c.type==="section" && c.path===part && c.item===root.item);
    if(!child){
      child=section(root.kind,part,part.split("/").at(-1)!,root.item);
      node.children!.push(child);
    }
    node=child;
  }
  return node;
}

export function packageNode(item:ResourceSummary,order?:Map<string,number>){
  const kind=item.type as Kind;
  const node=section(kind,"",displayName(item),item);
  for(const dir of item.directories??[])directory(node,dir);
  const paths=abilityFileNames(item);
  const entry=paths[0];
  const rank=(file:string)=>order?.get(fileKey(item.id,file))??Infinity;
  for(const file of paths.toSorted((a,b)=>rank(a)-rank(b))){
    const parts=file.split("/");
    const title=parts.pop()!;
    const key=fileKey(item.id,file);
    directory(node,parts.join("/")).children!.push({type:"article",kind,item,key,path:key,title});
  }
  if(entry)node.indexPath=fileKey(item.id,entry);
  return node;
}

function rootNode(kind:Kind,library:ReturnType<typeof useResourcesStore>,items:ResourceSummary[],order:Map<string,number>){
  const root=section(kind,"",kinds[kind]);
  for(const row of library.folders)if(row.type===kind)directory(root,row.folder);
  for(const item of items)if(item.type===kind)directory(root,item.folder).children!.push(packageNode(item,order));
  return root;
}

// 只调整空白。大整数、指数、键顺序和转义按原文保留。
function formatJson(text:string){
  const tokens=text.match(/"(?:\\.|[^"\\])*"|[^\s",:{}[\]]+|[,:{}[\]]/g)??[];
  let depth=0;
  const newline=()=>"\n"+"  ".repeat(depth);
  return tokens.map((token,i)=>{
    if(["{","["].includes(token))return ["}","]"].includes(tokens[i+1]!)?token:token+indent(1);
    if(["}","]"].includes(token))return ["{","["].includes(tokens[i-1]!)?token:indent(-1)+token;
    if(token===",")return token+newline();
    return token===":"?": ":token;
  }).join("");
  function indent(next:number){
    depth+=next;
    return newline();
  }
}

function syntax(text:string){
  try{JSON.parse(text);return "";}
  catch(error){
    const line=/line (\d+)/.exec(String(error))?.[1]??String(text.split("\n").length);
    return "JSON 格式有误，第 "+line+" 行，已保留草稿";
  }
}

export const useAbilityStore=defineStore("ability",()=>{
  const library=useResourcesStore();
  const route=useRoute();
  const router=useRouter();
  const ui=useUiStore();
  const active=computed(()=>route.name==="abilities");
  const actions=createEventHook<AbilityAction>();
  const dragging=shallowRef<AbilityNode>();
  const query=ref("");
  const kind=computed(()=>ABILITY_TYPES.find(k=>k===route.query.kind));
  const folder=computed(()=>kind.value && typeof route.query.folder==="string"?route.query.folder:"");
  const title=computed(()=>folder.value.split("/").at(-1)||(kind.value?kinds[kind.value]:"全部资源"));
  function browse(type?:Kind,path=""){
    query.value="";
    ui.closeOverlay();
    return router.push({name:"abilities",query:type?{kind:type,folder:path||undefined}:{}});
  }
  function back(){
    return router.push({name:"abilities",query:{kind:kind.value,folder:folder.value||undefined}});
  }
  function files(id:string){
    const entry=rows.value.find(row=>row.item.id===id);
    if(entry)return open(entry.key);
    ui.error("找不到能力入口，请核对原件");
  }
  const order=shallowRef(new Map<string,number>());
  const rank=(row:ResourceSummary)=>order.value.get(fileKey(row.id,""))??Infinity;
  const packages=computed(()=>ABILITY_TYPES.flatMap(type=>library.items.filter(item=>item.type===type).sort((a,b)=>rank(a)-rank(b))));
  const roots=computed(()=>ABILITY_TYPES.map(kind=>rootNode(kind,library,packages.value,order.value)));
  // 调整当前窗口里的显示顺序，不重排入口、执行定义或源文件清单。
  function arrange(node:AbilityNode,target:AbilityNode){
    const previous=order.value;
    const keys=isPackage(node)?packages.value.map(item=>fileKey(item.id,"")):rows.value.map(row=>row.key);
    keys.sort((a,b)=>(previous.get(a)??Infinity)-(previous.get(b)??Infinity));
    const index=keys.indexOf(target.key);
    keys.splice(keys.indexOf(node.key),1);
    keys.splice(index,0,node.key);
    const next=new Map(previous);
    keys.forEach((key,i)=>next.set(key,i));
    order.value=next;
    return ()=>{order.value=previous;};
  }
  const visible=computed(()=>{
    const term=query.value.trim().toLowerCase();
    return packages.value.filter(row=>(!kind.value || row.type===kind.value && inFolder(row.folder,folder.value))
      && [displayName(row),row.title,purpose(row)].some(value=>value.toLowerCase().includes(term)));
  });
  const opened=ref(new Set(ABILITY_TYPES.map(kind=>kind+"/")));
  const rows=computed(()=>packages.value.flatMap(item=>abilityFileNames(item).map(path=>({item,path,key:fileKey(item.id,path)}))));
  const selected=computed(()=>active.value?rows.value.find(row=>row.key===route.query.file):undefined);
  const key=computed(()=>selected.value?.key??"");
  const filename=computed(()=>selected.value?.path.split("/").at(-1)??"");
  const location=computed(()=>{
    const row=selected.value;
    return row?[kinds[row.item.type as Kind],row.item.folder,displayName(row.item),...row.path.split("/").slice(0,-1)].filter(Boolean).join(" / "):"";
  });
  const text=ref("");
  const ready=ref(false);
  const binary=ref(false);
  const issue=ref("");
  const status=ref("");
  const draft=shallowRef<ResourceSummary>();
  const errors=new Map<string,{text:string;item:ResourceSummary}>();
  const hasDrafts=()=>errors.size>0 && rows.value.some(row=>errors.has(row.key));
  const json=computed(()=>/\.json$/i.test(filename.value));
  const markdown=computed(()=>/\.md$/i.test(filename.value));
  const bad=computed(()=>json.value && ready.value ? syntax(text.value):"");
  let ticket=0;
  let inFlight:Promise<boolean>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const dirty=ref(false);
  function reset(){
    clearTimeout(timer);
    ticket++;
    dirty.value=ready.value=binary.value=false;
    status.value=issue.value=text.value="";
    draft.value=undefined;
  }

  async function load(){
    reset();
    const row=selected.value;
    if(!row)return;
    const target=ticket;
    collectAncestorKeys(roots.value,row.key).forEach(k=>opened.value.add(k));
    const cached=errors.get(row.key);
    try{
      const result=cached??await api.library.file.query({...library.current(row.item),path:row.path});
      if(target!==ticket)return;
      draft.value=cached?.item??row.item;
      binary.value=result.text===undefined;
      text.value=result.text??"";
      ready.value=true;
    }catch(e){if(target===ticket)issue.value=messageOf(e);}
  }

  watch(()=>library.binding,()=>{
    order.value=new Map();
    query.value="";
    dragging.value=undefined;
    errors.clear();
    opened.value=new Set(ABILITY_TYPES.map(kind=>kind+"/"));
    void load();
  });
  watch(key,()=>void load(),{immediate:true});
  watch(()=>selected.value?.item.version,version=>{
    if(!dirty.value && !inFlight && ready.value && version!==draft.value?.version)void load();
  });

  // 包版本因本窗其他文件的成功写入而前移时，同步保留的草稿。外部修改仍需核对旧版本。
  function advance(base:ResourceSummary,next:ResourceSummary,change?:AbilityChange){
    for(const [id,cached] of [...errors]){
      if(cached.item.id!==base.id || cached.item.version!==base.version)continue;
      cached.item=next;
      if(!change)continue;
      const source=fileKey(base.id,change.path);
      if(id!==source && !id.startsWith(source+"/"))continue;
      if(change.action==="remove" || change.action==="move")errors.delete(id);
      if(change.action==="move")errors.set(fileKey(base.id,change.to)+id.slice(source.length),cached);
    }
  }

  async function save(){
    const row=selected.value,base=draft.value;
    if(!row||!base||!dirty.value)return true;
    if(bad.value){
      errors.set(row.key,{item:base,text:text.value});
      return true;
    }
    const target=ticket, value=text.value;
    try{
      const next=await api.library.update.mutate({...library.current(base),fileChange:{action:"write",path:row.path,text:value}});
      if(target!==ticket)return true;
      draft.value=next;
      errors.delete(row.key);
      advance(base,next);
      await library.refresh();
      if(target!==ticket)return true;
      dirty.value=value!==text.value;
      if(!dirty.value)status.value="已保存";
      return true;
    }catch(e){
      if(target===ticket)issue.value=messageOf(e);
      return false;
    }
  }

  async function flush():Promise<boolean>{
    clearTimeout(timer);
    if(inFlight && !await inFlight)return false;
    if(!dirty.value)return true;
    inFlight??=save().finally(()=>{inFlight=undefined;});
    const ok=await inFlight;
    return ok && dirty.value && !bad.value ? flush() : ok;
  }

  function edit(value:string){
    if(!ready.value||value===text.value)return;
    issue.value=status.value="";
    text.value=value;
    dirty.value=true;
    clearTimeout(timer);
    timer=setTimeout(()=>void flush(),1000);
  }

  function format(){
    if(!json.value || bad.value)return;
    edit(formatJson(text.value));
  }

  async function open(path:string){
    ui.closeOverlay();
    const target=rows.value.find(row=>row.key===path);
    const sameScope=target?.item.type===kind.value && inFolder(target?.item.folder??"",folder.value);
    await router.push({name:"abilities",query:{file:path,kind:sameScope?kind.value:undefined,folder:sameScope&&folder.value||undefined}});
  }
  async function change(item:ResourceSummary,fileChange:AbilityChange,undoToken?:string){
    if(!await flush())throw new Error(issue.value);
    const latest=library.lookup(item);
    if(!latest)throw new Error("文件已变化，请刷新");
    const previous=key.value;
    const binding=library.binding;
    const next=await api.library.update.mutate({...library.current(latest),fileChange,undoToken});
    if(binding!==library.binding)return;
    advance(latest,next,fileChange);
    await library.refresh();
    const path=fileChange.path;
    if(fileChange.action==="remove" && previous && !key.value)await files(item.id);
    if(fileChange.action==="create")await open(fileKey(next.id,path));
    if(fileChange.action==="move" && (previous===fileKey(item.id,path)||previous.startsWith(fileKey(item.id,path)+"/"))){
      await open(fileKey(next.id,fileChange.to+previous.slice(item.id.length+1+path.length)));
    }
  }
  return {active,actions,dragging,query,kind,folder,title,visible,packages,browse,back,files,roots,opened,rows,key,filename,location,selected,markdown,json,text,bad,ready,binary,issue,status,dirty,edit,format,load,open,change,flush,advance,hasDrafts,arrange};
});
