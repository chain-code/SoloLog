<script setup lang="ts">
import type { TreeNode } from "@sololog/core/contract";
import { ElButton, ElTooltip, ElTree, type FilterNodeMethodFunction, type TreeInstance } from "element-plus";
import { ChevronRight, FileText, Folder, Lock, Plus, Star, X } from "lucide-vue-next";
import { computed, nextTick, ref, watch } from "vue";
import { collectAncestorKeys, directIndexPath, findNode, matchesKeyword } from "../../stores/treeUtils.ts";

/**
 * 目录树（L-1～L-6、L-13）：ElTree 负责展开收起、过滤、键盘操作、每层的缩进；这里接上 Hugo 目录的规则，
 * 画图标和每一层的参考线（docs/architecture.md 1.7 节）。第一层的目录加粗。
 * 结构操作随时可用（通用规则 10）：鼠标移到那一行时目录后面出现「＋」新建文章、文章后面出现「×」删除；
 * 右键菜单、把文章拖到目录上移动（L-7～L-11）。
 */
const props = defineProps<{
  nodes: TreeNode[];
  activePath: string;
  openKeys: Set<string>;
  keyword: string;
}>();

const emit = defineEmits<{
  expand: [key: string];
  collapse: [key: string];
  select: [path: string];
  newDoc: [section: TreeNode];
  trash: [article: TreeNode];
  menu: [node: TreeNode];
  drop: [article: TreeNode, section: TreeNode];
  dropCancelled: [];
}>();

/** 每深一层缩进多少（px） */
const INDENT = 16;
/** 展开箭头占的宽度的一半（px）：参考线对着上一层的箭头 */
const GUIDE_OFFSET = 9;

const tree = ref<TreeInstance>();
/**
 * L-3 展开的目录。auto-expand-parent 关掉：ElTree 每次按它重新展开时，不会把收起的上层目录又打开；
 * 打开文章时要展开的各级上层目录由外面一个个加进来（collectAncestorKeys）。
 */
const expandedKeys = computed(() => [...props.openKeys]);
const activeKey = computed(() => findNode(props.nodes, props.activePath)?.key ?? "");
const ancestorKeys = computed(() => new Set(collectAncestorKeys(props.nodes, props.activePath)));
/** 第一层的目录：加粗 */
const topKeys = computed(() => new Set(props.nodes.filter((node) => node.type === "section").map((node) => node.key)));

const treeProps = {
  label: "title",
  children: "children",
  class: (data: unknown) => {
    const node = data as TreeNode;
    return {
      "is-active": node.key === activeKey.value,
      "contains-active": ancestorKeys.value.has(node.key),
      "is-top": topKeys.value.has(node.key),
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

/** 目录、特殊目录（L-5）、文章的图标 */
function iconOf(data: unknown) {
  const node = asNode(data);
  return node.type === "article" ? FileText : node.special ? Star : Folder;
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
  return asNode(node.data).type === "article";
}

function allowDrop(_dragging: unknown, drop: { data: unknown }, type: "prev" | "inner" | "next"): boolean {
  return type === "inner" && asNode(drop.data).type === "section";
}

/**
 * 这次拖动有没有真的在树上松开：按 Esc 取消、拖到正文区松开时 ElTree 照样报 node-drop（按最后经过的目录），
 * 它自己的节点也已经挪了，要重读目录树还原
 */
const dropped = ref(false);

function onDrop(dragging: { data: unknown }, drop: { data: unknown }): void {
  if (dropped.value) {
    emit("drop", asNode(dragging.data), asNode(drop.data));
  } else {
    emit("dropCancelled");
  }
}

function onContextMenu(_event: Event, data: unknown): void {
  emit("menu", asNode(data));
}
</script>

<template>
  <ElTree
    ref="tree"
    class="content-tree"
    :data="nodes"
    node-key="key"
    :props="treeProps"
    :indent="INDENT"
    :icon="ChevronRight"
    :default-expanded-keys="expandedKeys"
    :auto-expand-parent="false"
    :filter-node-method="filterNode"
    :empty-text="keyword.trim() ? '没有匹配的文章' : '内容仓库里还没有文章'"
    draggable
    :allow-drag="allowDrag"
    :allow-drop="allowDrop"
    @dragstart.capture="dropped = false"
    @drop.capture="dropped = true"
    @node-click="onClick"
    @node-expand="onExpand"
    @node-collapse="onCollapse"
    @node-drop="onDrop"
    @node-contextmenu="onContextMenu"
  >
    <template #default="{ node, data }">
      <!-- 参考线：每深一层一条，对着上面那一层的箭头 -->
      <span
        v-for="depth in node.level - 1"
        :key="depth"
        class="tree-guide"
        :style="{ left: `${(depth - 1) * INDENT + GUIDE_OFFSET}px` }"
      />
      <span class="tree-node">
        <component
          :is="iconOf(data)"
          :class="['tree-icon', { section: asNode(data).type === 'section' }]"
        />
        <span
          class="tree-label"
          :title="asNode(data).title"
        >{{ asNode(data).title }}</span>
        <ElTooltip
          v-if="asNode(data).private"
          :content="asNode(data).type === 'section' ? '目录页私有。目录里的文章要各自设为私有才不发布，发布前会检查' : '私有，不会发布到博客'"
          placement="right"
          :show-after="300"
        >
          <Lock class="tree-lock" />
        </ElTooltip>
        <span class="tree-actions">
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
/* 行高 28px、圆角的行；展开箭头在左边，每层缩进 16px（ElTree 的 indent） */
.content-tree :deep(.el-tree-node__content) {
  position: relative;
  padding-right: 6px;
}

.content-tree :deep(.el-tree-node__expand-icon) {
  flex: none;
  width: 18px;
  padding: 0;
}

.content-tree :deep(.el-tree-node__expand-icon svg) {
  width: 13px;
  height: 13px;
}

/* 焦点在哪一行：圈只画在这一行上（ElTree 的焦点在连下层一起的那个节点上），点一下不画 */
.content-tree :deep(.el-tree-node:focus-visible) {
  outline: none;
}

.content-tree :deep(.el-tree-node:focus > .el-tree-node__content) {
  background: transparent;
}

.content-tree :deep(.el-tree-node:focus-visible > .el-tree-node__content) {
  background: var(--hover);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 55%, transparent) inset;
}

.tree-guide {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--guide);
}

.tree-node {
  display: flex;
  flex: 1;
  align-items: center;
  min-width: 0;
}

.tree-icon {
  width: 15px;
  height: 15px;
  flex: none;
  margin: 0 6px 0 2px;
  color: var(--text-secondary);
}

.tree-icon.section {
  color: var(--folder);
}

.tree-label {
  overflow: hidden;
  min-width: 0;
  flex: 1;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-lock {
  width: 11px;
  height: 11px;
  flex: none;
  margin-left: 5px;
  color: var(--text-tertiary);
}

/* 「＋」「×」：鼠标移到这一行上才显示（通用规则 10） */
.tree-actions {
  display: none;
  flex: none;
}

.tree-actions .el-button {
  width: 20px;
  height: 20px;
  padding: 0;
  border-radius: var(--radius-small);
  color: var(--text-secondary);
}

.tree-actions svg {
  width: 14px;
  height: 14px;
}

.content-tree :deep(.el-tree-node__content:hover .tree-actions) {
  display: inline-flex;
}

/* 第一层的目录加粗，和上面的隔开一点 */
.content-tree :deep(.el-tree-node.is-top) {
  margin-top: 4px;
}

.content-tree :deep(.el-tree-node.is-top:first-child) {
  margin-top: 0;
}

.content-tree :deep(.el-tree-node.is-top > .el-tree-node__content) {
  font-weight: 600;
}

/* L-1：它的各级上层目录蓝字 */
.content-tree :deep(.el-tree-node.contains-active > .el-tree-node__content .tree-label) {
  color: var(--accent-text);
}

.content-tree :deep(.el-tree-node.contains-active > .el-tree-node__content .tree-icon) {
  color: var(--accent);
}

/* L-1：当前文章浅灰底、加粗；焦点在树里时蓝底白字 */
.content-tree :deep(.el-tree-node.is-active > .el-tree-node__content) {
  background: var(--selected);
  font-weight: 600;
}

.content-tree:focus-within :deep(.el-tree-node.is-active > .el-tree-node__content) {
  background: var(--accent);
  color: var(--text-on-accent);
}

.content-tree:focus-within :deep(.el-tree-node.is-active > .el-tree-node__content .tree-icon),
.content-tree:focus-within :deep(.el-tree-node.is-active > .el-tree-node__content .tree-lock),
.content-tree:focus-within :deep(.el-tree-node.is-active > .el-tree-node__content .el-button),
.content-tree:focus-within :deep(.el-tree-node.is-active > .el-tree-node__content > .el-tree-node__expand-icon) {
  color: var(--text-on-accent);
}

/* L-9：拖动时目标目录高亮 */
.content-tree :deep(.el-tree-node.is-drop-inner > .el-tree-node__content) {
  background: var(--accent-soft);
  box-shadow: 0 0 0 1.5px var(--accent) inset;
}
</style>
