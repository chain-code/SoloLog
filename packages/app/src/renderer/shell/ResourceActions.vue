<script setup lang="ts">
import { onClickOutside, useEventListener } from "@vueuse/core";
import { ElButton, ElDialog, ElProgress } from "element-plus";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { CommandArgs, ResourceSummary, ResourceType } from "@sololog/core/contract";
import { api, errorField, messageOf } from "../api/index.ts";
import { createResourceFolder, folderMenu, folderRequest, folderSections, followFolder, popup as pickMenu } from "./folderActions.ts";
import FolderRemoval from "../components/FolderRemoval.vue";
import MoveDialog from "../components/MoveDialog.vue";
import { askName, confirmDanger } from "../components/confirm.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { useDocStore } from "../stores/doc.ts";
import { useVaultStore } from "../stores/vault.ts";
import { useWorkspaceStore } from "../stores/workspace.ts";
import { useUiStore } from "../stores/ui.ts";
import { findSection, folderPaths, resourceChoices, type SkillNode, skillTree } from "../stores/treeUtils.ts";
import { inFolder, resourceType } from "../stores/resourceUtils.ts";
import { useNavigation } from "./navigation.ts";
import {
  checkedState, endResourceDrag, menu, movedId, moveRequest, refreshBatch, refreshing,
  refreshItems, requested, type Progress, type Refresh,
} from "./resourceActions.ts";

const props = defineProps<{ prepare:()=>Promise<boolean> }>();
const nav = useNavigation();
const docs = useDocStore();
const vault = useVaultStore();
const route = useRoute();
const router = useRouter();
const catalog = useResourcesStore();
const workspace = useWorkspaceStore();
const ui = useUiStore();
const type = computed(() => nav.library.value && resourceType(nav.library.value.key));
const popup = ref<HTMLElement>();
const target = shallowRef<ResourceSummary>();
const folder = ref("");
const undo = shallowRef<{item: ResourceSummary; folder:string}>();
const progress = ref<Progress & {type:ResourceType; total:number}>();
const tree = computed(() => skillTree(
  catalog.items.filter(row => row.type===type.value),
  catalog.folders.filter(row => row.type===type.value),
));
const choices = computed(() => resourceChoices(tree.value));
const popupStyle = computed(() => ({
  top: Math.min(menu.value?.y ?? 0,window.innerHeight-136)+"px",
  left: Math.min(menu.value?.x ?? 0,window.innerWidth-186)+"px",
}));
let timer:ReturnType<typeof setTimeout> | undefined;

function clearMenu() {
  menu.value = undefined;
}
onClickOutside(popup,clearMenu);
useEventListener(window,"keydown",event => {
  if (event.key==="Escape") {
    clearMenu();
    endResourceDrag();
  }
});
function reset() {
  if (progress.value) progress.value.stopped=true;
  clearTimeout(timer);
  undo.value=target.value=progress.value=undefined;
  clearMenu();
  endResourceDrag();
  movedId.value="";
  checkedState.clear();
}
onBeforeUnmount(reset);
watch(() => catalog.binding,reset);
watch(type,() => { clearMenu(); endResourceDrag(); target.value=undefined; });

const moveFolder = ref<InstanceType<typeof MoveDialog>>();
const removal = ref<InstanceType<typeof FolderRemoval>>();

async function chooseChange(
  input:CommandArgs<"library.folderImpact">,
  title:string, command:string,
):Promise<CommandArgs<"library.changeFolder"> | undefined> {
  if (command==="rename") {
    const name=await askName("新的目录名称","重命名目录",title);
    if (name && name!==title) return {...input,action:"rename",name};
  }
  if (command==="move") {
    const folders=folderSections(tree.value);
    const node=findSection(folders,input.folder);
    if (!node) throw new Error("目录已变化，请重新选择");
    const parent=await moveFolder.value?.pick(node,folders);
    if (parent!=null) return {...input,action:"move",parent};
  }
  if (command==="trash") {
    const impact=await api.library.folderImpact.query(input);
    const action=await removal.value?.choose(title,impact);
    if (action) return {...input,action,version:impact.version,confirmed:true};
  }
}

async function followChange(change:CommandArgs<"library.changeFolder">, next:string) {
  const previous=catalog.detail;
  await Promise.all([catalog.refresh(),workspace.refresh()]);
  if (change.binding!==catalog.binding || change.type!==type.value) return;
  if (catalog.problem) throw new Error(catalog.problem);
  const branch=route.query.folder;
  if (previous && inFolder(previous.folder,change.folder)) {
    if (catalog.lookup(previous)) await catalog.open(previous);
    else {
      catalog.close();
      await router.replace({name:route.name,query:next ? {folder:next} : {}});
    }
  } else if (typeof branch==="string" && inFolder(branch,change.folder)) {
    const path=change.action==="delete" ? next : followFolder(branch,change.folder,next);
    await router.replace({name:route.name,query:path ? {folder:path} : {}});
  }
  if (next) folderPaths(next).forEach(path => catalog.reading.expanded.add("/"+path));
  ui.success(change.action==="rename" ? "目录已重命名" : change.action==="move" ? "目录移动成功" : "目录已删除");
}

async function manageFolder(node:SkillNode) {
  const kind=type.value;
  if (!kind || kind==="article" || refreshing.value) return;
  const input={binding:catalog.binding,type:kind,folder:node.id.slice(1)};
  const command=await pickMenu(folderMenu(false));
  if (!command || kind!==type.value || input.binding!==catalog.binding) return;
  if (command==="newSection") {
    const name=await askName(`在「${node.title}」下新建子目录，填名称：`,"新建目录");
    if (!name || !await workspace.enable() || input.binding!==catalog.binding) return;
    await createResourceFolder(kind,input.folder,name);
    ui.success("目录创建成功");
    return;
  }
  if (catalog.editing && catalog.detail && inFolder(catalog.detail.folder,input.folder)) {
    if (kind!=="tool" && kind!=="bookmark") return ui.error("请先保存或取消当前修改");
    if (!await props.prepare()) return;
  }
  if (catalog.busy) return;
  const change=await chooseChange(input,node.title,command);
  if (!change || catalog.busy || kind!==type.value || input.binding!==catalog.binding) return;
  catalog.busy=true;
  try {
    const result=await api.library.changeFolder.mutate(change);
    undo.value=undefined;
    await followChange(change,result.folder);
  } finally {catalog.busy=false;}
}

watch(folderRequest,async node => {
  if (!node) return;
  folderRequest.value=undefined;
  clearMenu();
  try { await manageFolder(node); }
  catch (error) { ui.error(messageOf(error)); }
});

async function prepareRow(row:ResourceSummary) {
  if (row.type!==type.value || refreshing.value) return;
  const dirty = catalog.editing && row.id===catalog.detail?.id;
  if (!await props.prepare() || catalog.busy) return;
  return dirty ? catalog.detail : row;
}

async function changed(item:ResourceSummary) {
  if (item.id===catalog.detail?.id && !catalog.editing) await catalog.open(item);
  await Promise.all([catalog.refresh(),workspace.refresh()]);
}

async function toggle(item:ResourceSummary) {
  clearMenu();
  const current = await prepareRow(item);
  if (!current) return;
  try {
    const result = await api.library.visibility.mutate({...catalog.current(current),private:!current.private});
    await changed(result);
    if (result.private) ui.success("已设为私有，已上线的旧版仍需撤下");
  } catch (error) { ui.error(messageOf(error)); }
}

function selectTarget(item:ResourceSummary) {
  folder.value="";
  target.value=item;
  clearMenu();
}

async function writeMove(item:ResourceSummary,folder:string) {
  const input = {...catalog.current(item),folder};
  try {
    return await api.library.update.mutate(input);
  } catch (error) {
    if (errorField(error)!=="confirmPublic") throw error;
    if (await confirmDanger(messageOf(error)+" "+item.title,"确认公开范围","确认公开")) {
      return api.library.update.mutate({...input,confirmPublic:true});
    }
  }
}

async function locate(item:ResourceSummary) {
  folderPaths(item.folder).forEach(part => catalog.reading.expanded.add("/"+part));
  const path = route.query.folder;
  if (typeof path==="string" && !inFolder(item.folder,path)) {
    await router.push({name:route.name,query:{folder:item.folder}});
  }
  movedId.value=item.id;
  await nextTick();
  for (const node of document.querySelectorAll('[data-id="'+CSS.escape(item.id)+'"]')) {
    node.scrollIntoView({block:"nearest"});
  }
}

async function move(row:ResourceSummary,folder:string,reverse=false) {
  const item = await prepareRow(row);
  if (!item || item.folder===folder) return;
  if (reverse && item.version!==row.version) return ui.error("资料已变化，请重新选择目录");
  catalog.busy=true;
  try {
    const result = await writeMove(item,folder);
    if (!result) return;
    target.value=undefined;
    await changed(result);
    if (result.type!==type.value) return;
    clearTimeout(timer);
    await locate(result);
    undo.value=reverse ? undefined : {item:result,folder:item.folder};
    timer=setTimeout(() => {undo.value=undefined; movedId.value="";},6800);
    if (reverse) ui.success("已撤销移动");
  } catch (error) { ui.error(messageOf(error)); }
  finally { catalog.busy=false; }
}
watch(moveRequest,value => {
  if (value) void move(value.item,value.folder);
  moveRequest.value=undefined;
});

async function check(row:ResourceSummary) {
  const input=catalog.current(row);
  if (row.missing.length) throw new Error(row.missing.join("、"));
  if (row.bookmark && row.bookmark.kind!=="link") {
    const detail=await api.library.refresh.mutate(input);
    if (catalog.binding===input.binding && catalog.detail?.id===row.id && !catalog.editing) catalog.accept(detail);
  } else {
    await api.library.check.mutate(input);
  }
  if (catalog.binding===input.binding) checkedState.set(row.id,"ok");
}

async function reloadDocs(scope:Refresh) {
  if (!await docs.flushBeforeLeave()) return;
  const target=scope.scope==="one" ? {path:scope.id} : scope.scope==="folder" ? {folder:scope.folder} : undefined;
  const path=nav.currentPath.value;
  if (!await vault.loadTree("all",target)) return ui.error(vault.treeError);
  if (path && path===nav.currentPath.value && await docs.flushBeforeLeave() && !await docs.open(path)) return;
  ui.success("已重读文章并更新索引");
}

async function refresh(scope:Refresh) {
  const kind=type.value;
  if (!kind || refreshing.value || !await props.prepare()) return;

  const binding=catalog.binding;
  refreshing.value=true;
  try {
    if (kind==="article") return await reloadDocs(scope);
    await catalog.reloadExternal();
    if (catalog.problem) return ui.error(catalog.problem);
    if (catalog.binding!==binding) return;
    const rows=refreshItems(catalog.items,kind,scope);
    progress.value={type:kind,done:0,total:rows.length,stopped:false,title:"",failures:[]};
    await refreshBatch(rows,progress.value,check);
    if (catalog.binding!==binding) return;
    for (const failure of progress.value.failures) checkedState.set(failure.id,"error");
    await catalog.reloadExternal();
  } catch (error) { ui.error(messageOf(error)); }
  finally { refreshing.value=false; }
}
watch(requested,value => {
  clearMenu();
  if (value) void refresh(value);
  requested.value=undefined;
});
</script>

<template>
  <MoveDialog ref="moveFolder" />
  <FolderRemoval ref="removal" />
  <div
    v-if="progress && progress.type===type"
    class="notice chrome"
    role="status"
  >
    <template v-if="refreshing">
      <span>正在刷新 {{ progress.title }}</span>
      <ElProgress
        v-if="progress.total"
        :percentage="Math.round(100*progress.done/progress.total)"
        :show-text="false"
      />
      {{ progress.done }} / {{ progress.total }}
      <ElButton
        text
        :disabled="progress.stopped"
        @click="progress.stopped=true"
      >
        {{ progress.stopped?'正在停止':'停止' }}
      </ElButton>
    </template>
    <template v-else>
      {{ progress.stopped?'已停止':'刷新完成' }}，成功 {{ progress.done-progress.failures.length }} 项
      <span
        v-if="progress.failures.length"
        :title="progress.failures.map(f=>f.message).join('\n')"
      >{{ progress.failures.length }} 项失败 · {{ progress.failures[0].message }}</span>
      <ElButton
        v-if="progress.failures.length"
        link
        type="primary"
        @click="requested={scope:'retry',ids:progress.failures.map(f=>f.id)}"
      >
        重试失败项
      </ElButton>
      <ElButton
        text
        aria-label="关闭刷新结果"
        @click="progress=undefined"
      >
        ×
      </ElButton>
    </template>
  </div>
  <Teleport to="body">
    <div
      v-if="menu"
      ref="popup"
      class="actions chrome"
      :style="popupStyle"
    >
      <ElButton
        text
        @click="selectTarget(menu.item)"
      >
        移动到…
      </ElButton>
      <ElButton
        text
        @click="requested={scope:'one',id:menu.item.id}"
      >
        刷新此项
      </ElButton>
      <ElButton
        text
        @click="toggle(menu.item)"
      >
        {{ menu.item.private?'设为公开':'设为私有' }}
      </ElButton>
    </div>
    <div
      v-if="undo && type===undo.item.type"
      class="undo chrome"
      role="status"
    >
      已移动到「{{ undo.item.folder }}」
      <ElButton
        link
        aria-label="撤销移动"
        @click="move(undo.item,undo.folder,true)"
      >
        撤销
      </ElButton>
    </div>
  </Teleport>
  <ElDialog
    :model-value="!!target"
    title="移动到…"
    width="420px"
    append-to-body
    @close="target=undefined"
  >
    <strong>{{ target?.title }}</strong>
    <div class="destinations">
      <ElButton
        v-for="row in choices"
        :key="row.path"
        text
        :type="row.path===folder?'primary':'default'"
        :disabled="row.path===target?.folder"
        @click="folder=row.path"
      >
        {{ row.label }}
      </ElButton>
    </div>
    <template #footer>
      <ElButton @click="target=undefined">
        取消
      </ElButton>
      <ElButton
        type="primary"
        :disabled="!folder || catalog.busy"
        @click="target && move(target,folder)"
      >
        移动
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.notice,.undo { display:flex; align-items:center; gap:12px; padding:6px 14px; border-radius:var(--radius); }
.notice { background:var(--accent-soft); color:var(--accent-text); margin:12px 28px 0; font-size:13px; }
.notice span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }
.notice .el-progress { width:100px; }
.actions,.undo { position:fixed; z-index:2900; box-shadow:0 6px 22px #16203220; }
.actions,.destinations { display:flex; flex-direction:column; padding:6px; border-radius:var(--radius); }
.actions { background:var(--el-bg-color); width:174px; border:1px solid var(--el-border-color); }
.actions .el-button,.destinations .el-button { justify-content:flex-start; margin:0; }
.destinations { max-height:45vh; overflow:auto; }
.undo { left:50%; bottom:26px; transform:translateX(-50%); background:#24324a; color:white; }
.undo .el-button { color:#a6d1ff; }
</style>
