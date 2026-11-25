<script setup lang="ts">
import type { TreeNode } from "@sololog/core/contract";
import { ElButton, ElDialog, ElTreeSelect } from "element-plus";
import { computed, ref, watch } from "vue";
import { useUiStore } from "../../stores/ui.ts";
import { useVaultStore } from "../../stores/vault.ts";

/**
 * 「移动到…」（L-9、L-11）：在目录列表里选目标目录。文章不能放到根层；目录不能移到它自己或下层，可以移到根层。
 * 用 pick() 打开，选好返回目录路径（根层是 ""），取消返回 null。
 */
const vault = useVaultStore();
const ROOT_KEY = "section:root";

const open = ref(false);
const title = ref("");
const selected = ref<string | null>(null);
const moving = ref<TreeNode | null>(null);
let settle: ((value: string | null) => void) | null = null;

interface Option {
  key: string;
  title: string;
  path: string;
  disabled: boolean;
  children: Option[];
}

function toOptions(nodes: TreeNode[], blocked: string | null): Option[] {
  return nodes
    .filter((node) => node.type === "section")
    .map((node) => {
      const path = node.path ?? "";
      const inside = blocked !== null && (path === blocked || path.startsWith(`${blocked}/`));
      return { key: node.key, title: node.title, path, disabled: inside, children: inside ? [] : toOptions(node.children ?? [], blocked) };
    });
}

const options = computed<Option[]>(() => {
  const node = moving.value;
  const blocked = node?.type === "section" ? (node.path ?? "") : null;
  const sections = toOptions(vault.tree, blocked);
  // 目录可以移到 docs/ 第一层；文章要放在某个目录里
  return node?.type === "section" ? [{ key: ROOT_KEY, title: "docs（第一层）", path: "", disabled: false, children: [] }, ...sections] : sections;
});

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

function pick(node: TreeNode): Promise<string | null> {
  moving.value = node;
  title.value = `把「${node.title}」移动到…`;
  selected.value = null;
  open.value = true;
  return new Promise((resolve) => {
    settle = resolve;
  });
}

// E-1：切回阅读模式时关掉，当作取消
const ui = useUiStore();
watch(
  () => ui.editDialogsEpoch,
  () => {
    if (open.value) {
      finish(null);
    }
  },
);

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
    <ElTreeSelect
      v-model="selected"
      class="move-target"
      :data="options"
      node-key="key"
      :props="{ label: 'title', children: 'children', disabled: 'disabled' }"
      check-strictly
      filterable
      default-expand-all
      placeholder="选择目标目录"
    />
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
.move-target {
  width: 100%;
}
</style>
