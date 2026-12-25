<script setup lang="ts">
import type { TreeNode } from "@sololog/core/contract";
import { ElButton, ElDialog, ElInput, ElTree, type FilterNodeMethodFunction, type TreeInstance } from "element-plus";
import { ChevronRight, Folder, Search } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import { matchesKeyword } from "../stores/treeUtils.ts";
import { useVaultStore } from "../stores/vault.ts";

/**
 * 「移动到…」（L-9、L-11）：在目录列表里选目标目录。文章不能放到根层；目录不能移到它自己或下层，可以移到根层；
 * 现在所在的目录灰着。用 pick() 打开，选好返回目录路径（根层是 ""），取消返回 null。
 */
const vault = useVaultStore();
const ROOT_KEY = "section:root";

const open = ref(false);
const title = ref("");
const selected = ref<string | null>(null);
const keyword = ref("");
const tree = ref<TreeInstance>();
const moving = ref<TreeNode | null>(null);
const resourceFolders = ref<TreeNode[]>();
let settle: ((value: string | null) => void) | null = null;

interface Option {
  key: string;
  title: string;
  path: string;
  disabled: boolean;
  children: Option[];
}

/** blocked 是正在移动的目录（它自己和下层不能选），current 是现在所在的目录 */
function toOptions(nodes: TreeNode[], blocked: string | null, current: string): Option[] {
  return nodes
    .filter((node) => node.type === "section")
    .map((node) => {
      const path = node.path ?? "";
      const inside = blocked !== null && (path === blocked || path.startsWith(`${blocked}/`));
      const here = path === current;
      return {
        key: node.key,
        title: here ? `${node.title}（现在的位置）` : node.title,
        path,
        disabled: inside || here,
        children: inside ? [] : toOptions(node.children ?? [], blocked, current),
      };
    });
}

const options = computed<Option[]>(() => {
  const node = moving.value;
  if (!node) {
    return [];
  }
  const path = node.path ?? "";
  const current = path.split("/").slice(0, -1).join("/");
  const sections = toOptions(resourceFolders.value ?? vault.tree, node.type === "section" ? path : null, current);
  // 目录可以移到 docs/ 第一层；文章要放在某个目录里
  const title = resourceFolders.value ? "根目录" : "docs";
  const root: Option = { key: ROOT_KEY, title: title + (current ? "（第一层）" : "（第一层，现在的位置）"), path: "", disabled: !current, children: [] };
  return node.type === "section" ? [root, ...sections] : sections;
});

const treeProps = {
  label: "title",
  children: "children",
  class: (data: unknown) => ({ "is-unavailable": (data as Option).disabled }),
};

/** 这一项或它的上层目录的标题包含关键字（同目录树的过滤，L-4） */
const filterNode: FilterNodeMethodFunction = (value, _data, node) => {
  const titles: string[] = [];
  for (let current: typeof node | null = node; current && current.level > 0; current = current.parent) {
    titles.push((current.data as Option).title);
  }
  return matchesKeyword(titles, String(value ?? ""));
};

watch(keyword, (value) => tree.value?.filter(value.trim()));

function onClick(data: unknown): void {
  const option = data as Option;
  if (!option.disabled) {
    selected.value = option.key;
  }
  // 灰着的点了不算：高亮留在原来选的那个
  tree.value?.setCurrentKey(selected.value ?? undefined);
}

function find(options: Option[], key: string): Option | undefined {
  for (const option of options) {
    if (option.key === key) return option;
    const found = find(option.children, key);
    if (found) return found;
  }
  return undefined;
}

function finish(value: string | null): void {
  open.value = false;
  settle?.(value);
  settle = null;
}

function confirm(): void {
  const option = selected.value ? find(options.value, selected.value) : undefined;
  finish(option ? option.path : null);
}

function pick(node: TreeNode, folders?:TreeNode[]): Promise<string | null> {
  resourceFolders.value=folders;
  moving.value = node;
  title.value = `把「${node.title}」移动到…`;
  selected.value = null;
  keyword.value = "";
  open.value = true;
  return new Promise((resolve) => {
    settle = resolve;
  });
}

defineExpose({ pick });
</script>

<template>
  <ElDialog
    v-model="open"
    :title="title"
    width="420px"
    align-center
    @closed="finish(null)"
  >
    <ElInput
      v-model="keyword"
      class="search-field"
      placeholder="过滤目录"
      aria-label="过滤目录"
      :prefix-icon="Search"
      clearable
    />
    <div class="move-tree">
      <ElTree
        v-if="open"
        ref="tree"
        :data="options"
        node-key="key"
        :props="treeProps"
        :icon="ChevronRight"
        :indent="16"
        default-expand-all
        highlight-current
        :expand-on-click-node="false"
        :filter-node-method="filterNode"
        empty-text="没有匹配的目录"
        @node-click="onClick"
      >
        <template #default="{ data }">
          <Folder class="folder" />
          <span class="label">{{ (data as Option).title }}</span>
        </template>
      </ElTree>
    </div>
    <template #footer>
      <ElButton @click="finish(null)">
        取消
      </ElButton>
      <ElButton
        type="primary"
        :disabled="!selected"
        @click="confirm"
      >
        移动
      </ElButton>
    </template>
  </ElDialog>
</template>

<style scoped>
.move-tree {
  height: 260px;
  margin-top: 8px;
  overflow-y: auto;
  padding: 5px;
  border-radius: var(--radius-group);
  background: var(--group-bg);
  box-shadow: var(--shadow-group);
}

.move-tree :deep(.el-tree-node__expand-icon) {
  flex: none;
  width: 18px;
  padding: 0;
}

.folder {
  width: 15px;
  height: 15px;
  flex: none;
  margin: 0 6px 0 2px;
  color: var(--folder);
}

.label {
  overflow: hidden;
  text-overflow: ellipsis;
}

.move-tree :deep(.is-current > .el-tree-node__content) {
  background: var(--accent);
  color: var(--text-on-accent);
}

.move-tree :deep(.is-current > .el-tree-node__content .folder),
.move-tree :deep(.is-current > .el-tree-node__content > .el-tree-node__expand-icon) {
  color: var(--text-on-accent);
}

.move-tree :deep(.is-unavailable > .el-tree-node__content) {
  color: var(--text-tertiary);
}
</style>
