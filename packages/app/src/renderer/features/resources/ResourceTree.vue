<script setup lang="ts">
import { type LibraryKey, searchResources } from "@sololog/core/contract";
import { ElButton, ElTabs, ElTabPane, ElInput, ElTree, type FilterNodeMethodFunction, type TreeInstance } from "element-plus";
import { Folder, Lock, Search } from "lucide-vue-next";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { LIBRARY_ICONS, useNavigation } from "../../shell/navigation.ts";
import { folderPaths, matchesKeyword, type SkillNode, skillTree } from "../../stores/treeUtils.ts";
import { useUiStore } from "../../stores/ui.ts";
import { useResourcesStore } from "../../stores/resources.ts";
import { resourceType } from "../../stores/resourceUtils.ts";
import { dragging, dragResource, endResourceDrag, moveRequest, movedId, resourceMenu } from "../../shell/resourceActions.ts";
import { cardIcons, cardRow } from "./BookmarkCards.vue";
import { folderRequest } from "../../shell/folderActions.ts";
import FolderButton from "../../shell/FolderButton.vue";
import { useWorkspaceStore } from "../../stores/workspace.ts";

const props = defineProps<{ libraryKey: LibraryKey }>();
const emit = defineEmits<{ create: [folder: string] }>();
const type = computed(() => resourceType(props.libraryKey));
const workspace = useWorkspaceStore();
const resources = useResourcesStore();
const tab = ref("tree");
const rows = computed(() => resources.items.filter(item => item.type === type.value));
const counts = computed(() => {
  const count=new Map<string,number>();
  for (const row of rows.value) {
    for (const path of folderPaths(row.folder)) count.set("/"+path,(count.get("/"+path) ?? 0)+1);
  }
  return count;
});
const rowIcons = computed(() => new Map(rows.value.map(item => [item.id,
  item.bookmark || item.tool ? cardIcons[cardRow(item).card.icon] : LIBRARY_ICONS[nav.library.value?.icon ?? "Blocks"],
])));
const ui = useUiStore();
const nav = useNavigation();
const router = useRouter();
const route = useRoute();
const current = computed(() => typeof route.query.folder === "string"
  ? "/" + route.query.folder : resources.detail?.id);
const folder = computed(() => typeof route.query.folder === "string" ? route.query.folder : resources.detail?.folder);
const branch = computed(() => folder.value ? folderPaths(folder.value).map(path => "/" + path) : []);
const expanded = computed(() => [...resources.reading.expanded]);
// ElTree 设置当前项时会自动展开祖先。历史恢复、重读时只高亮已可见的节点。
const visibleCurrent = computed(() => branch.value.every(key => key === current.value || resources.reading.expanded.has(key))
  ? current.value : undefined);
const keyword = ref("");
const tree = ref<TreeInstance>();
// WS-07 同库导航沿用已展开分支。后退时 ElTree 只会补开，须收起在下一页才打开的分支。
watch([() => resources.reading, folder, () => resources.binding], ([page, path, source], [last, , previous]) => {
  if (last && page !== last && source === previous) {
    if (page.focusedFolder === null) page.expanded = new Set(last.expanded);
    else for (const key of last.expanded) {
      if (!page.expanded.has(key)) tree.value?.getNode(key)?.collapse();
    }
  }
  // 当前路径只在首次定位或移动后展开，手动收起后点别处的箭头不应把它重新打开。
  page.focusedFolder ??= "";
  if (!path || page.focusedFolder === path) return;
  page.focusedFolder = path;
  for (const key of branch.value) page.expanded.add(key);
}, { immediate: true });
const data = computed(() => skillTree(rows.value, resources.folders.filter(item => item.type === type.value)));
const results = computed(() => searchResources(rows.value, keyword.value, type.value));
watch(tab, () => { keyword.value = ""; });
watch(() => resources.detail?.id, (id) => {
  if (!id) return;
  tab.value = "tree";
  keyword.value = "";
  tree.value?.$el.querySelector(".is-current > .el-tree-node__content")?.scrollIntoView({ block:"nearest" });
}, { flush:"post" });
const match: FilterNodeMethodFunction = (value, item, node) => {
  const names = [item.title];
  for (let parent = node.parent; parent?.level; parent = parent.parent) names.push(parent.data.title);
  return matchesKeyword(names, value);
};
watch([keyword, data], () => tree.value?.filter(keyword.value), { flush: "post" });

const over = ref("");
let expandTimer:ReturnType<typeof setTimeout> | undefined;
function leave() {
  clearTimeout(expandTimer);
  over.value="";
}
onBeforeUnmount(leave);
watch(dragging,item => {
  leave();
  if (item) {
    tab.value="tree";
    keyword.value="";
  }
});
function begin(event:DragEvent,node:SkillNode) {
  const item = rows.value.find(row=>row.id===node.id);
  if (item) dragResource(event,item);
}
function context(event:Event,node:SkillNode) {
  if (!(event instanceof MouseEvent)) return;
  const item = rows.value.find(row=>row.id===node.id);
  if (item) resourceMenu(event,item);
  else if (node.children) folderRequest.value=node;
}
function hover(event:DragEvent,node:SkillNode) {
  const item=dragging.value;
  if (!node.children || item?.type!==type.value || item.folder===node.id.slice(1)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect="move";
  if (over.value===node.id) return;
  leave();
  over.value=node.id;
  expandTimer=setTimeout(()=>tree.value?.getNode(node.id)?.expand(),550);
}
function drop(event:DragEvent,node:SkillNode) {
  if (!dragging.value || over.value!==node.id) return;
  event.preventDefault();
  moveRequest.value={item:dragging.value,folder:node.id.slice(1)};
  endResourceDrag();
}

function select(node: SkillNode): void {
  if (node.children) {
    ui.closeOverlay();
    if (current.value === node.id) resources.reading.expanded.add(node.id);
    void router.push({ name:props.libraryKey, query:{ folder:node.id.slice(1) } });
    return;
  }
  ui.closeOverlay();
  void nav.openResource({ type: type.value, id: node.id });
}
</script>

<template>
  <ElTabs
    v-model="tab"
    class="catalog-tabs"
  >
    <ElTabPane
      name="tree"
      label="目录"
    />
    <ElTabPane
      name="find"
      label="搜索"
    />
  </ElTabs>
  <div
    class="tree"
    :class="{sorting:dragging}"
  >
    <small v-if="workspace.list.problem">{{ workspace.list.problem }}</small>
    <small v-if="resources.problem || resources.damage">{{ resources.problem || resources.damage }}</small>
    <ElInput
      v-model="keyword"
      :placeholder="tab === 'tree' ? '按标题过滤' : '搜索内容与文件名'"
      :aria-label="tab === 'tree' ? '按标题过滤' : '搜索本库'"
      :prefix-icon="Search"
      clearable
    />
    <template v-if="tab === 'find'">
      <p>{{ results.length }} 项结果</p>
      <ElButton
        v-for="item in results"
        :key="item.id"
        class="result"
        text
        @contextmenu.prevent="resourceMenu($event,item)"
        @click="select(item)"
      >
        <b>{{ item.title }}</b><small>{{ item.folder }}</small>
      </ElButton>
    </template>
    <template v-else>
      <ElButton
        v-if="type === 'bookmark' || type === 'tool'"
        class="bookmark-link"
        :aria-label="type==='bookmark'?'全部收藏':'全部工具'"
        :aria-current="!current ? 'page' : undefined"
        text
        @click="nav.openPage(libraryKey)"
      >
        {{ type==='bookmark'?'全部收藏':'全部工具' }}
        <small>{{ rows.length }}</small>
      </ElButton>
      <ElTree
        ref="tree"
        :data="data"
        node-key="id"
        :current-node-key="visibleCurrent"
        :indent="17"
        :filter-node-method="match"
        :empty-text="keyword.trim() ? '没有匹配的资料' : '暂无资料'"
        :default-expanded-keys="expanded"
        :auto-expand-parent="false"
        :expand-on-click-node="false"
        @node-expand="node => resources.reading.expanded.add(node.id)"
        @node-collapse="node => resources.reading.expanded.delete(node.id)"
        @node-click="select"
        @node-contextmenu="context"
      >
        <template #default="{ data: item }">
          <div
            class="tree-row"
            :class="{leaf:!item.children,over:over===item.id || item.id===movedId}"
            :draggable="!item.children"
            :data-folder="item.children?item.id.slice(1):undefined"
            :data-id="item.children?undefined:item.id"
            @dragstart="begin($event,item)"
            @dragend="endResourceDrag"
            @dragover="hover($event,item)"
            @dragleave="!($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node) && leave()"
            @drop="drop($event,item)"
          >
            <Folder
              v-if="item.children"
              :size="16"
              class="folder"
            />
            <component
              :is="rowIcons.get(item.id)"
              v-else
              :size="16"
            />
            <span
              class="tree-label"
              :title="item.title"
            >{{ item.title }}</span>
            <Lock
              v-if="item.private"
              :size="13"
              aria-label="私有"
            />
            <small v-if="item.children && !dragging">{{ counts.get(item.id) ?? 0 }}</small>
            <FolderButton
              v-if="item.children"
              :row="item.id.slice(1)"
              :title="item.title"
              @create="emit('create', $event)"
            />
          </div>
        </template>
      </ElTree>
    </template>
  </div>
  <div class="move-tip">
    {{ dragging ? '松开移入目录 · Esc 取消' : '拖到目录移动 · 右键更多' }}
  </div>
</template>

<style scoped>
.tree-row { display:flex; align-items:center; flex:1; min-width:0; height:100%; border-radius:var(--radius); }
.tree-row.leaf { cursor:grab; }
.tree-row.over { color:var(--accent-text); background:var(--accent-soft); outline:1px solid var(--accent-text); outline-offset:-1px; }
.sorting :deep(.el-tree-node__content:has(.leaf)) { height:0; overflow:hidden; pointer-events:none; }
.sorting .folder-button { visibility:hidden; }
.move-tip { font-size:12px; color:var(--text-secondary); padding:12px 16px; border-top:1px solid var(--el-border-color-light); }
.catalog-tabs { padding: 4px 12px; }
.bookmark-link { width: 100%; justify-content: flex-start; margin: 5px 0 0; }
.bookmark-link :deep(> span) { flex:1; justify-content:space-between; }
.tree-row small { margin-right:4px; }
.result.el-button { width:100%; justify-content:flex-start; text-align:left; height:auto; margin:0; }
.result :deep(span) { display:grid; gap:4px; min-width:0; }
.result b, .result small { overflow:hidden; text-overflow:ellipsis; }
small { color:var(--text-secondary); font-size:var(--font-size-small); }
.tree {
  padding: 4px 12px;
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.el-tree {
  margin-top: 10px;
  --el-tree-node-content-height: var(--resource-row-height);
}

.folder {
  color: var(--folder);
}

.tree-label {
  flex: 1;
  padding: 0 6px;
  text-overflow: ellipsis;
  overflow: hidden;
}

.tree :deep(.is-current > .el-tree-node__content), .bookmark-link[aria-current=page] {
  border-radius: var(--radius);
  color: var(--accent-text);
  background-color: var(--accent-soft);
}
</style>
