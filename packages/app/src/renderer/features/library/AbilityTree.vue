<script setup lang="ts">
import { watchDebounced } from "@vueuse/core";
import { type TreeNode } from "@sololog/core/contract";
import { ElButton, ElInput, ElTabs, ElTabPane } from "element-plus";
import { Search, LayoutGrid, Ellipsis, Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../../api/index.ts";
import FolderButton from "../../shell/FolderButton.vue";
import { fileKey, displayName, purpose, canArrange, canDrop, movable, useAbilityStore, type AbilityNode } from "../../stores/ability.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import { matchesKeyword } from "../../stores/treeUtils.ts";
import ContentTree from "./ContentTree.vue";

const ability=useAbilityStore();
const catalog=useResourcesStore();
const ui=useUiStore();
const tab=ref("tree");
const keyword=ref("");
const hits=ref(new Set<string>());
const term=computed(()=>tab.value==="search"?keyword.value.trim():"");
const results=computed(()=>term.value?ability.rows.filter(({key,item,path})=>
  hits.value.has(key) || matchesKeyword([item.folder,item.title,displayName(item),purpose(item),path],term.value)):[]);
watch([term,()=>catalog.binding],()=>{hits.value.clear();});
watchDebounced([term,()=>catalog.binding],async ([keyword,binding],_,cleanup)=>{
  if(!keyword || !binding)return;
  let cancelled=false;
  cleanup(()=>{cancelled=true;});
  try{
    const paths=await api.library.searchAbilityFiles.query({binding,keyword});
    if(!cancelled && keyword===term.value && binding===catalog.binding){
      hits.value=new Set(paths.map(row=>fileKey(row.id,row.path)));
    }
  }catch(e){if(!cancelled)ui.error(messageOf(e));}
},{debounce:150});

const selectedFolder=computed(()=>!ability.key && ability.kind?ability.kind+"/"+ability.folder:undefined);
watch(tab,()=>{keyword.value="";});
watch(()=>ability.key,()=>{tab.value="tree";keyword.value="";});
function menu(node:TreeNode,anchor?:HTMLElement){
  void ability.actions.trigger({node:node as AbilityNode,action:"context",anchor});
}
function folder(node:AbilityNode){
  if(!node.item)void ability.browse(node.kind,node.path);
}
function allowed(from:AbilityNode,to:AbilityNode){
  return canDrop(from,to)||canArrange(from,to);
}
function accepts(target:AbilityNode){
  return !!ability.dragging && allowed(ability.dragging,target);
}
function drop(target:AbilityNode){
  const node=ability.dragging;
  ability.dragging=undefined;
  if(node && allowed(node,target))void ability.actions.trigger({node,action:"drop",target});
}
async function move(from:TreeNode,to:TreeNode){
  await ability.actions.trigger({action:"drop",node:from as AbilityNode,target:to as AbilityNode});
  // ElTree 会先移动节点，取消或写入失败后按实际目录复位。
  await catalog.refresh();
}
</script>

<template>
  <ElTabs
    v-model="tab"
    class="ability-tabs"
  >
    <ElTabPane
      label="目录"
      name="tree"
    />
    <ElTabPane
      label="搜索"
      name="search"
    />
  </ElTabs>
  <nav
    class="ability-nav"
    aria-label="能力库目录"
  >
    <ElInput
      v-model="keyword"
      :aria-label="tab==='tree'?'按标题过滤':'搜索能力库'"
      :placeholder="tab==='tree'?'按标题过滤':'搜索标题和正文'"
      :prefix-icon="Search"
      clearable
    />
    <ElButton
      v-if="tab==='tree'"
      class="all"
      text
      :icon="LayoutGrid"
      :type="!ability.kind && !ability.key?'primary':'default'"
      :bg="!ability.kind && !ability.key"
      aria-label="全部资源"
      @click="keyword='';ability.browse()"
    >
      全部资源<small>{{ ability.packages.length }}</small>
    </ElButton>
    <div class="tree">
      <ContentTree
        v-if="tab==='tree'"
        files
        :draggable-file="movable"
        :can-move-file="allowed"
        :drop-target="accepts"
        :selected-folder="selectedFolder"
        :nodes="ability.roots"
        :keyword="keyword"
        :active-path="ability.key"
        :open-keys="ability.opened"
        @select="ability.open"
        @collapse="ability.opened.delete($event)"
        @expand="ability.opened.add($event)"
        @menu="menu"
        @folder="folder"
        @drop="move"
        @drop-cancelled="catalog.refresh()"
        @receive="drop"
      >
        <template #create="{node}">
          <FolderButton
            :ability="node as AbilityNode"
            :row="node.key"
            :title="node.title"
          />
        </template>
        <template #actions="{node}">
          <div
            v-if="(node as AbilityNode).item || node.path"
            class="node-tools"
          >
            <ElButton
              text
              :icon="Ellipsis"
              :aria-label="node.title+'的更多操作'"
              @click.stop="ability.actions.trigger({node:node as AbilityNode,action:'context',anchor:$event.currentTarget as HTMLElement})"
            />
            <ElButton
              v-if="movable(node as AbilityNode)"
              text
              :icon="Trash2"
              :aria-label="'删除'+node.title"
              @click.stop="ability.actions.trigger({node:node as AbilityNode,action:'trash'})"
            />
          </div>
        </template>
      </ContentTree>
      <template v-else>
        <small v-if="term && !results.length">没有匹配的文件</small>
        <ElButton
          v-for="row in results"
          :key="row.key"
          text
          class="result"
          @click="ability.open(row.key)"
        >
          {{ displayName(row.item) }} / {{ row.path }}
        </ElButton>
      </template>
    </div>
  </nav>
</template>

<style scoped>
.all { justify-content:flex-start; flex:none; margin:0 10px 8px; }
.all :deep(span) { width:100%; justify-content:space-between; }
.node-tools { display:none; }
:deep(.el-tree-node__content:hover) .node-tools, .node-tools:focus-within { display:flex; }
.node-tools .el-button { width:21px; height:22px; padding:0; margin:0; color:inherit; }
.node-tools .el-button+.el-button:hover { color:var(--danger-text); }
.ability-tabs { flex:none; margin:0 12px 8px; }
.ability-nav { display:flex; flex-direction:column; flex:1; min-height:0; }
.ability-nav > .el-input { width:auto; flex:none; margin:0 12px 8px; }
.tree { flex:1; min-height:0; overflow-y:auto; padding:0 5px 14px 10px; }
.result { width:100%; margin:0; justify-content:flex-start; height:auto; white-space:normal; overflow-wrap:anywhere; }
</style>
