<script setup lang="ts">
import type { ComparedFile, ProjectAsset } from "@sololog/core/contract";
import { onKeyStroke } from "@vueuse/core";
import { ElButton, ElDrawer, ElEmpty } from "element-plus";
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch, type Component } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, messageOf } from "../../api/index.ts";
import { confirmDanger } from "../../components/confirm.ts";
import ProjectDiff from "./ProjectDiff.vue";
import SkillCapture from "./SkillCapture.vue";
import { choices, useInstallStore, type Filter } from "../../stores/install.ts";
import { projectKinds, useProjectsStore, type ProjectFilter, type ProjectSummary } from "../../stores/projects.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import ProjectChat from "./ProjectChat.vue";
import ProjectList from "./ProjectList.vue";
import ProjectReader from "./ProjectReader.vue";

const props=defineProps<{id:string; views:{skill:Component;resource:Component}}>();
const projects=useProjectsStore();
const chat=projects.conversation(props.id);
const project=computed(()=>projects.items.find(row=>row.id===props.id));
const workspace=useWorkspaceStore();
const library=useResourcesStore();
const install=useInstallStore();
const ui=useUiStore();
const vault=useVaultStore();
const route=useRoute();
const router=useRouter();
const list=ref<InstanceType<typeof ProjectList>>();
const active=computed(()=>chat.inventory.find(r=>r.id===route.query.asset));
const current=shallowRef<ProjectSummary>();
const scanning=ref(false);
const saving=shallowRef<"compare"|"batch"|ProjectAsset>();
const stamp=ref("");
const problem=ref("");
const capture=shallowRef<ProjectAsset[]>();
const wide=ref(false);
watch(()=>workspace.list.binding,()=>{
  capture.value=undefined;
  comparison.value=undefined;
});
const comparison=shallowRef<{row:ProjectAsset;files:ComparedFile[]}>();
let disposed=false;
onScopeDispose(()=>disposed=true);

watch(()=>workspace.list.sourceId,source=>{
  void install.refresh(source ? workspace.list.binding : "",props.id);
},{immediate:true});

function installResource(filter:Filter = {query:""},records=false) {
  const matches=choices(library.items,filter);
  const item=filter.query && matches.length===1 ? matches[0] : undefined;
  const client=vault.view!.settings.ai.tool;
  void install.start({binding:workspace.list.binding,projectId:props.id,client,item,filter},records);
}

async function scan() {
  if (scanning.value || saving.value) return;
  scanning.value=true;
  problem.value="";
  try {
    const items=await api.projects.scan.query({projectId:props.id});
    if (disposed) return;
    chat.inventory=items;
    stamp.value=new Date().toTimeString().slice(0,5);
  } catch (error) {
    if (disposed) return;
    chat.inventory=[];
    problem.value=messageOf(error);
  } finally {
    scanning.value=false;
  }
}
onMounted(scan);
watch(()=>install.completed,()=>{
  if(install.result?.projectId===props.id)void scan();
});

function read(row?:ProjectAsset,stored=false) {
  void router.push({name:"projects",query:{project:props.id,asset:row?.id,stored:stored?"1":undefined}});
}
function locate(target:ProjectFilter) {
  if (active.value) read();
  list.value?.locate(target);
}
onKeyStroke("Escape",e=>{
  if (active.value && !e.defaultPrevented && !comparison.value && !document.querySelector('[role="dialog"]')) read();
});

function target({id,version}:ProjectAsset) {
  return {projectId:props.id,id,version};
}

async function compare(row:ProjectAsset) {
  if (saving.value) return;
  saving.value="compare";
  try {
    const files=await api.projects.compare.query(target(row));
    if (!disposed) {wide.value=false;comparison.value={row,files};}
  } catch (e) {
    if (!disposed) ui.error(messageOf(e));
  } finally {
    saving.value=undefined;
  }
}

async function save(rows:ProjectAsset[],mode:"single"|"batch"|"update"="single",infos?:{title:string;description:string}[]) {
  if (saving.value || !rows.length) return;
  if(mode!=="update" && !infos && rows.every(row=>row.type==="skill")) {
    capture.value=rows;
    return;
  }
  if(mode==="update" && !await confirmDanger("以项目原件更新库中版本，保留目录、可见性和历史。项目文件保持不变。","更新库中版本？","确认更新"))return;
  saving.value=mode==="batch" ? "batch" : rows[0];
  const confirmVersion=mode==="update" ? rows[0]?.library?.version : undefined;
  try {
    if (!await workspace.enable()) {
      if (workspace.list.problem) ui.error(workspace.list.problem);
      return;
    }
    const failures:string[]=[];
    for (const [index,row] of rows.entries()) {
      if (disposed) return;
      try {
        const result=await api.projects.store.mutate({...target(row),confirmVersion,abilityInfo:infos?.[index]});
        chat.inventory=chat.inventory.map(item=>item.id===row.id ? result : item);
      } catch (e) {
        failures.push(row.title+" · "+messageOf(e));
      }
    }
    if (disposed) return;
    comparison.value=undefined;
    const count=rows.length-failures.length;
    if(count)capture.value=undefined;
    if (count) await Promise.all([workspace.refresh(),library.refresh(workspace.list.binding)]);
    if (failures.length) ui.error("完成 "+count+" 项，未存入："+failures.join("，"));
    else ui.success(confirmVersion ? "已更新库中版本" : "已存入 "+(rows.every(row=>row.type===rows[0].type)?projectKinds[rows[0].type].title:"能力库")+" · "+count+" 项 · 默认私有");
  } finally {
    saving.value=undefined;
  }
}
</script>

<template>
  <section
    v-if="project"
    class="project-page"
    :class="{reading:active}"
  >
    <ProjectList
      v-show="!active"
      ref="list"
      :project-id="id"
      :items="chat.inventory"
      :scanning="scanning"
      :saving="saving"
      :stamp="stamp"
      :error="problem"
      @refresh="scan"
      @read="read"
      @save="save"
      @compare="compare"
      @install="installResource()"
      @records="installResource(undefined,true)"
    >
      <template #memory>
        <slot name="memory" />
      </template>
    </ProjectList>
    <ProjectReader
      v-if="active"
      :project-id="id"
      :items="chat.inventory"
      :row="active"
      :views="views"
      :stored="route.query.stored==='1' && !!active.library"
      :saving="!!saving"
      :storing="saving===active"
      @back="read()"
      @read="read"
      @compare="compare"
      @save="save"
      @loaded="current=$event"
    />
    <ProjectChat
      :id="id"
      :reading="!!active"
      :current="active ? current:undefined"
      @install="installResource"
      @locate="locate"
    >
      <template #preview="{item}">
        <slot
          name="preview"
          :item="item"
        />
      </template>
    </ProjectChat>
    <SkillCapture
      v-if="capture"
      :rows="capture"
      :project-id="id"
      :saving="!!saving"
      @close="capture=undefined"
      @confirm="save(capture,capture.length>1?'batch':'single',$event)"
    />
    <ElDrawer
      v-if="comparison"
      :model-value="true"
      class="project-changes"
      title="查看变更"
      :size="wide?'calc(100vw - 16px)':'min(1120px,calc(100vw - 32px))'"
      append-to-body
      :before-close="done=>{if(!saving)done()}"
      @closed="comparison=undefined"
    >
      <ProjectDiff
        v-model:wide="wide"
        :files="comparison.files"
        :title="comparison.row.title"
      />
      <template #footer>
        <span class="effect">仅更新资料库，项目原件保持不变。</span>
        <ElButton
          :disabled="!!saving"
          @click="comparison=undefined"
        >
          返回
        </ElButton>
        <ElButton
          type="primary"
          :loading="!!saving"
          @click="save([comparison.row],'update')"
        >
          更新库中版本
        </ElButton>
      </template>
    </ElDrawer>
  </section>
  <ElEmpty
    v-else
    description="当前电脑未接入这个项目"
  />
</template>

<style scoped>
:global(.project-changes .el-drawer__header) { margin-bottom:0; padding-bottom:0; }
:global(.project-changes .el-drawer__body) { padding-top:12px; }
.project-page {
  --page-gutter:clamp(22px,3.3vw,54px);
  height:100%; display:grid; grid-template-rows:minmax(0,1fr) auto; grid-template-columns:minmax(0,1fr);
  font-size:var(--font-size-lead); overflow-wrap:anywhere; container-type:inline-size;
}
.inventory,.project-chat,.chatbar { min-width:0; margin-inline:auto; width:min(calc(100% - 2 * var(--page-gutter)),1050px); }
.inventory { padding-top:clamp(16px,3.2vh,28px); }
.project-page.reading { grid-template-columns:clamp(192px,16.8vw,255px) minmax(0,1fr); }
.reading .project-chat,.reading .chatbar { width:min(calc(100% - 2 * var(--page-gutter)),var(--resource-width)); }
.project-page .project-chat { max-height:48vh; }
.effect {margin-right:18px; color:var(--text-secondary); font-size:var(--font-size-ui); }
@media(max-width:950px) {
  .project-page { --page-gutter:18px; }
}
@container (max-width:720px) {
  .reading .project-chat,.reading .chatbar { grid-column:1 / -1; }
}
</style>
