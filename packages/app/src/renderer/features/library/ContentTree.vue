<script setup lang="ts">
import type { TreeNode } from "@sololog/core/contract";
import { ElButton, ElTooltip, ElTree, type FilterNodeMethodFunction, type TreeInstance } from "element-plus";
import { Bookmark, ChevronRight, FileText, Folder, FolderOpen, Lock, Plus, X } from "lucide-vue-next";
import { computed, nextTick, ref, watch } from "vue";
import { collectAncestorKeys, directIndexPath, findNode, matchesKeyword } from "../../stores/treeUtils.ts";

/**
 * 目录树（L-1～L-6、L-13）：ElTree 负责展开收起、过滤、键盘操作；这里只接上 Hugo 目录的规则和 macOS 边栏的样子。
 * 第一层的 bookFlatSection 目录显示成分组标题。
 * 编辑模式（editable）下：目录后面有「＋」新建文章、文章后面有「×」删除、右键菜单、把文章拖到目录上移动（L-7～L-11）。
 */
const props = defineProps<{
  nodes: TreeNode[];
  activePath: string;
  openKeys: Set<string>;
  keyword: string;
  editable: boolean;
}>();

const emit = defineEmits<{
  expand: [key: string];
  collapse: [key: string];
  select: [path: string];
  newDoc: [section: TreeNode];
  trash: [article: TreeNode];
  menu: [node: TreeNode];
  drop: [article: TreeNode, section: TreeNode];
}>();

const tree = ref<TreeInstance>();
/**
 * L-3 展开的目录。auto-expand-parent 关掉：ElTree 每次按它重新展开时，不会把收起的上层目录又打开；
 * 打开文章时要展开的各级上层目录由外面一个个加进来（collectAncestorKeys）。
 */
const expandedKeys = computed(() => [...props.openKeys]);
const activeKey = computed(() => findNode(props.nodes, props.activePath)?.key ?? "");
const ancestorKeys = computed(() => new Set(collectAncestorKeys(props.nodes, props.activePath)));
const groupKeys = computed(() => new Set(props.nodes.filter((node) => node.type === "section" && node.flat).map((node) => node.key)));

const treeProps = {
  label: "title",
  children: "children",
  class: (data: unknown) => {
    const node = data as TreeNode;
    return {
      "is-active": node.key === activeKey.value,
      "contains-active": ancestorKeys.value.has(node.key),
      "is-group": groupKeys.value.has(node.key),
    };
  },
};

/** L-4：这一项或它的上层目录的标题包含关键字 */
const filterNode: FilterNodeMethodFunction = (value, _data, node) => {
  const titles: string[] = [];
  for (let current: typeof node | null = node; current && current.level > 0; current = current.parent) {
    titles.push((current.data as TreeNode).title);
  }
  return matchesKeyword(titles, String(value ?? ""));
};

function applyFilter(): void {
  tree.value?.filter(props.keyword.trim());
}

watch(() => props.keyword, applyFilter);
// 重新加载后 ElTree 换了一批节点，过滤要重新做一次
watch(
  () => props.nodes,
  () => {
    void nextTick(applyFilter);
  },
);

function asNode(data: unknown): TreeNode {
  return data as TreeNode;
}

function onClick(data: unknown): void {
  const node = asNode(data);
  const indexPath = directIndexPath(node);
  if (indexPath) {
    emit("select", indexPath);
  } else if (node.type === "article" && node.path) {
    emit("select", node.path);
  }
}

function onExpand(data: unknown): void {
  emit("expand", asNode(data).key);
}

function onCollapse(data: unknown): void {
  emit("collapse", asNode(data).key);
}

/** L-9：只拖文章，只能放进目录里 */
function allowDrag(node: { data: unknown }): boolean {
  return props.editable && asNode(node.data).type === "article";
}

function allowDrop(_dragging: unknown, drop: { data: unknown }, type: "prev" | "inner" | "next"): boolean {
  return type === "inner" && asNode(drop.data).type === "section";
}

function onDrop(dragging: { data: unknown }, drop: { data: unknown }): void {
  emit("drop", asNode(dragging.data), asNode(drop.data));
}

function onContextMenu(_event: Event, data: unknown): void {
  if (props.editable) {
    emit("menu", asNode(data));
  }
}
</script>

<template>
  <ElTree
    ref="tree"
    class="content-tree"
    :data="nodes"
    node-key="key"
    :props="treeProps"
    :indent="12"
    :icon="ChevronRight"
    :default-expanded-keys="expandedKeys"
    :auto-expand-parent="false"
    :filter-node-method="filterNode"
    :empty-text="keyword.trim() ? '没有匹配的文章' : '内容仓库里还没有文章'"
    :draggable="editable"
    :allow-drag="allowDrag"
    :allow-drop="allowDrop"
    @node-click="onClick"
    @node-expand="onExpand"
    @node-collapse="onCollapse"
    @node-drop="onDrop"
    @node-contextmenu="onContextMenu"
  >
    <template #default="{ node, data }">
      <span
        class="tree-node"
        :class="asNode(data).type"
      >
        <template v-if="!groupKeys.has(asNode(data).key)">
          <Bookmark
            v-if="asNode(data).special"
            class="tree-icon"
          />
          <FolderOpen
            v-else-if="asNode(data).type === 'section' && node.expanded"
            class="tree-icon"
          />
          <Folder
            v-else-if="asNode(data).type === 'section'"
            class="tree-icon"
          />
          <FileText
            v-else
            class="tree-icon"
          />
        </template>
        <span class="tree-label">{{ asNode(data).title }}</span>
        <ElTooltip
          v-if="asNode(data).private"
          :content="asNode(data).type === 'section' ? '目录页私有。目录里的文章要各自设为私有才不发布，发布前会检查' : '私有，不会发布到博客'"
          placement="right"
          :show-after="300"
        >
          <Lock class="tree-lock" />
        </ElTooltip>
        <span
          v-if="editable"
          class="tree-actions"
        >
          <ElButton
            v-if="asNode(data).type === 'section'"
            text
            size="small"
            title="在这个目录下新建文章"
            aria-label="新建文章"
            @click.stop="emit('newDoc', asNode(data))"
          >
            <Plus />
          </ElButton>
          <ElButton
            v-else
            text
            size="small"
            title="删除这篇文章"
            aria-label="删除文章"
            @click.stop="emit('trash', asNode(data))"
          >
            <X />
          </ElButton>
        </span>
      </span>
    </template>
  </ElTree>
</template>

<style scoped>
.content-tree {
  --el-tree-node-content-height: 28px;
  --el-tree-node-hover-bg-color: var(--hover);
  --el-tree-expand-icon-color: var(--text-tertiary);
  background: transparent;
  color: var(--text);
  font-size: var(--font-size-ui);
}

.content-tree :deep(.el-tree-node__content) {
  margin: 1px 0;
  border-radius: var(--radius-sm);
}

.content-tree :deep(.el-tree-node__expand-icon) {
  padding: 4px;
}

.content-tree :deep(.el-tree-node__expand-icon svg) {
  width: 12px;
  height: 12px;
}

.content-tree :deep(.el-tree-node:focus > .el-tree-node__content) {
  background: var(--hover);
}

.tree-node {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding-right: 6px;
}

.tree-icon {
  width: 15px;
  height: 15px;
  flex: none;
  color: var(--text-secondary);
}

.tree-node.section .tree-icon {
  color: var(--accent);
}

.tree-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-lock {
  width: 12px;
  height: 12px;
  flex: none;
  color: var(--text-tertiary);
}

/* 编辑模式的「＋」「×」：鼠标移到这一行上才显示 */
.tree-actions {
  display: none;
  margin-left: auto;
}

.tree-actions .el-button {
  width: 22px;
  height: 20px;
  padding: 0;
  color: var(--text-secondary);
}

.tree-actions svg {
  width: 13px;
  height: 13px;
}

.content-tree :deep(.el-tree-node__content:hover .tree-actions) {
  display: inline-flex;
}

.tree-node {
  flex: 1;
}

/* L-9：拖动时目标目录高亮 */
.content-tree :deep(.el-tree-node.is-drop-inner > .el-tree-node__content) {
  background: var(--selected);
  box-shadow: inset 0 0 0 1px var(--accent);
}

/* 第一层的 bookFlatSection 目录：macOS 边栏的分组标题 */
.content-tree :deep(.el-tree-node.is-group > .el-tree-node__content) {
  margin-top: 10px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  font-weight: 600;
}

.content-tree :deep(.el-tree-node.is-group > .el-tree-node__content:hover) {
  background: transparent;
}

/* L-1：当前文章高亮，上层目录用「包含当前文章」的颜色 */
.content-tree :deep(.el-tree-node.contains-active > .el-tree-node__content .tree-label) {
  color: var(--accent);
}

.content-tree :deep(.el-tree-node.is-active > .el-tree-node__content) {
  background: var(--selected);
}

.content-tree :deep(.el-tree-node.is-active > .el-tree-node__content .tree-label),
.content-tree :deep(.el-tree-node.is-active > .el-tree-node__content .tree-icon) {
  color: var(--accent);
  font-weight: 500;
}
</style>
