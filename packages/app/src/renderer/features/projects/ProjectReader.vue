<script setup lang="ts">
import type { DraftInput, PackageType, ProjectAsset, SkillFile } from "@sololog/core/contract";
import { ElButton } from "element-plus";
import { ArrowLeft, Check, ChevronDown, ChevronRight, FolderOpen, GitCompareArrows, LibraryBig, LockKeyhole, Plus } from "lucide-vue-next";
import { computed, reactive, ref, shallowRef, watch, type Component } from "vue";
import { api, messageOf } from "../../api/index.ts";
import type { ProjectReading } from "../../components/ResourceFrame.vue";
import { LIBRARY_ICONS } from "../../shell/navigation.ts";
import { projectGroups, projectKinds, type ProjectSummary } from "../../stores/projects.ts";
import { useResourcesStore } from "../../stores/resources.ts";

const props=defineProps<{
  projectId:string; items:ProjectAsset[]; row:ProjectAsset; stored:boolean; saving:boolean; storing:boolean;
  views:{skill:Component;resource:Component};
}>();
const emit=defineEmits<{
  read:[row:ProjectAsset,library?:boolean]; back:[]; save:[rows:ProjectAsset[]]; compare:[row:ProjectAsset]; loaded:[item?:ProjectSummary]
}>();
const library=useResourcesStore();
const current=shallowRef<{draft:DraftInput;files:SkillFile[];project:ProjectReading;private?:boolean}>();
const expanded=reactive(new Set<PackageType>([props.row.type]));
const positions=reactive<Record<string,ProjectReading["position"]>>({});
const problem=ref("");
const groups=computed(()=>projectGroups(props.items,!!props.row.subproject));
const kind=computed(()=>projectKinds[props.row.type]);

function open(id:string) {
  const row=props.items.find(r=>r.id===id);
  if (row) emit("read",row);
}

async function load(row:ProjectAsset, stored:boolean) {
  const {id,type,version}=row;
  const target={projectId:props.projectId,id,version};
  const key=JSON.stringify([id,stored]);
  const position=positions[key] ??= reactive({});
  if (stored && row.library) {
    const source={binding:library.binding,ref:{type,id:row.library.id}};
    const [saved,links]=await Promise.all([api.library.detail.query(source),api.library.links.query(source)]);
    if (!saved.draft || saved.version!==row.library.version) throw new Error("库中版本已变化，请返回项目列表刷新");
    const binding=library.current(saved);
    const project:ProjectReading={
      position,open,stored:true,entries:[],
      related:links.flatMap(link=>{
        const match=props.items.find(item=>item.type===link.target.type && item.library?.id===link.target.id);
        return match && !link.missing ? [{...match,draftId:link.target.id}] : [];
      }),
      readFile:path=>api.library.file.query({...binding,path}),
    };
    return {draft:saved.draft,files:saved.files,project,private:saved.private || saved.inherited};
  }
  const original=await api.projects.original.query(target);
  const project:ProjectReading={
    position,open,related:original.related,entries:original.entries,executors:original.executors,
    readFile:path=>api.projects.file.query({...target,path}),
  };
  return {draft:original.draft,files:original.files,project};
}

watch([()=>props.row.id,()=>props.row.version,()=>props.stored],async(_value,_prior,onCleanup)=>{
  let stale=false;
  onCleanup(()=>stale=true);
  expanded.add(props.row.type);
  problem.value="";
  current.value=undefined;
  emit("loaded");
  try {
    const result=await load(props.row,props.stored);
    if (stale) return;
    current.value=result;
    emit("loaded",{title:result.draft.title,description:props.row.description,files:result.files});
  } catch (e) {
    if (!stale) problem.value=messageOf(e);
  }
},{immediate:true});
</script>

<template>
  <nav
    class="siblings"
    aria-label="项目资源导航"
  >
    <ElButton
      text
      type="primary"
      :icon="ArrowLeft"
      @click="emit('back')"
    >
      返回项目列表
    </ElButton>
    <div class="groups">
      <div
        v-for="(group,key) in projectKinds"
        :key="key"
        class="group"
      >
        <ElButton
          text
          class="heading"
          :aria-expanded="expanded.has(key)"
          :aria-label="'展开或收起 '+group.label"
          @click="expanded.has(key) ? expanded.delete(key):expanded.add(key)"
        >
          <component
            :is="expanded.has(key)?ChevronDown:ChevronRight"
            :size="14"
          />
          <component
            :is="LIBRARY_ICONS[group.icon]"
            :size="17"
          />
          {{ group.label }}<small>{{ groups[key]?.length ?? 0 }}</small>
        </ElButton>
        <template v-if="expanded.has(key)">
          <ElButton
            v-for="item in groups[key]"
            :key="item.id"
            text
            class="sibling"
            :aria-current="item.id===row.id ? 'page':undefined"
            :title="item.title+' · '+item.id"
            :aria-label="item.title"
            @click="emit('read',item)"
          >
            <component
              :is="LIBRARY_ICONS[group.icon]"
              :size="14"
            />
            <span>{{ item.title }}</span>
            <Check
              v-if="item.library?.state==='in'"
              class="status"
              :size="14"
            />
            <i
              v-else-if="item.library"
              class="updated"
              title="有变化"
            />
          </ElButton>
          <small
            v-if="!groups[key].length"
            class="empty"
          >暂无资源</small>
        </template>
      </div>
    </div>
  </nav>
  <div class="body">
    <component
      :is="row.type==='skill'?views.skill:views.resource"
      v-if="current"
      :item="current.draft"
      :files="current.files"
      :project="current.project"
    >
      <template #header="{openFile}">
        <div class="headline">
          <ElButton
            class="mini"
            text
            aria-label="返回项目列表"
            :icon="ArrowLeft"
            @click="emit('back')"
          />
          <span class="tile"><component
            :is="LIBRARY_ICONS[kind.icon]"
            :size="20"
          /></span>
          <h1>{{ current.draft.title }}</h1>
          <ElButton
            v-if="stored"
            :icon="FolderOpen"
            @click="emit('read',row)"
          >
            查看项目原件
          </ElButton>
          <ElButton
            v-else-if="row.library?.state==='in'"
            :icon="LibraryBig"
            @click="emit('read',row,true)"
          >
            查看库中版
          </ElButton>
          <ElButton
            v-else-if="row.library"
            :disabled="saving"
            :icon="GitCompareArrows"
            @click="emit('compare',row)"
          >
            查看变更
          </ElButton>
          <ElButton
            v-else
            type="primary"
            :disabled="saving && !storing"
            :icon="Plus"
            :loading="storing"
            @click="emit('save',[row])"
          >
            {{ storing ? '存入中…' : '存入 '+kind.title }}
          </ElButton>
        </div>
        <div class="origin">
          <LockKeyhole :size="14" />
          <span>{{ stored ? '库中版本 · '+(current.private?'私有':'公开') : '项目原件 · 只读' }}</span>
          <span>/</span>
          <ElButton
            link
            title="阅读入口文件"
            @click="openFile"
          >
            {{ stored ? kind.title+' / '+current.draft.title : row.id }}
          </ElButton>
        </div>
      </template>
    </component>
    <div
      v-else
      class="loading"
    >
      <ElButton
        class="mini"
        text
        :icon="ArrowLeft"
        @click="emit('back')"
      >
        返回项目列表
      </ElButton>
      <p :role="problem?'alert':'status'">
        {{ problem || '正在读取…' }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.siblings { grid-row:1 / span 2; display:flex; flex-direction:column; padding:18px 12px; border-right:1px solid var(--separator); background:var(--panel-bg); min-height:0; }
.siblings .el-button { width:100%; justify-content:flex-start; padding:0 9px; margin:0; }
.groups { overflow-y:auto; margin-top:13px; padding-top:13px; border-top:1px solid var(--separator); }
.group { margin-bottom:6px; }
.group .el-button { height:35px; gap:8px; }
.group .el-button :deep(>span) { display:contents; }
.group .heading { font-size:var(--font-size-lead); font-weight:600; }
.group .sibling { width:calc(100% - 16px); margin:2px 0 2px 16px; }
.sibling span span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.sibling[aria-current] { background:var(--accent-soft); color:var(--accent-text); font-weight:600; }
.group small,.group .status,.updated { margin-left:auto; }
.group small { color:var(--text-secondary); font-size:var(--font-size-small); font-weight:400; }
.empty { padding-left:32px; }
.status { color:var(--success-text); }
.updated { width:6px; height:6px; border-radius:var(--radius-pill); background:var(--warning); }
.body { min-height:0; min-width:0; padding:clamp(18px,3.8vh,34px) var(--page-gutter) 0; }
.headline,.origin { display:flex; align-items:center; gap:12px; }
.headline h1 { min-width:0; margin-right:auto; }
.tile { width:37px; height:37px; display:grid; place-items:center; flex:none; border-radius:var(--radius-popover); color:var(--accent-text); background:var(--accent-soft); }
.origin,.origin .el-button { font-size:var(--font-size-small); color:var(--text-secondary); }
.origin { margin-top:11px; gap:8px; }
.origin span { white-space:nowrap; }
.origin .el-button { min-width:0; font-family:var(--font-mono); }
.origin .el-button :deep(span) { overflow:hidden; text-overflow:ellipsis; display:block; }
.mini { display:none; }
@container (max-width:720px) {
  .body { grid-column:1 / -1; }
  .siblings,.tile { display:none; }
  .mini { display:inline-flex; }
  .headline h1 { font-size:var(--font-size-large); }
}
</style>
