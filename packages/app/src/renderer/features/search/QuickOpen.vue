<script setup lang="ts">
import type { DocRef } from "@sololog/core/contract";
import { type AutocompleteInstance, ElAutocomplete, ElDialog } from "element-plus";
import { Lock } from "lucide-vue-next";
import { nextTick, ref } from "vue";
import { api } from "../../api/index.ts";
import { ancestorTitles } from "../../stores/treeUtils.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { useOpenAtSection } from "../../shell/openAtSection.ts";

/**
 * 快速打开（S-2，Ctrl+P）：输入几个字，按标题和路径匹配，上下键选、回车打开；没输入时列出最近打开的 10 篇。
 * 下拉的列表和键盘操作交给 Element Plus 的 ElAutocomplete。
 */
const vault = useVaultStore();
const openAtSection = useOpenAtSection();

const visible = ref(false);
const query = ref("");
/** 下拉列表是按哪个字搜出来的 */
const listed = ref<string | null>(null);
const input = ref<AutocompleteInstance | null>(null);

type Item = DocRef & { value: string; folder: string };

async function fetch(text: string, callback: (items: Item[]) => void): Promise<void> {
  try {
    const refs = await api.search.quickOpen.query({ q: text.trim() });
    listed.value = text.trim();
    callback(refs.map((ref) => ({ ...ref, value: ref.title, folder: ancestorTitles(vault.tree, ref.path).join(" / ") })));
  } catch {
    callback([]);
  }
}

function choose(item: Record<string, unknown>): void {
  visible.value = false;
  void openAtSection(String(item.path));
}

/**
 * 回车一律自己处理，不交给 ElAutocomplete：刚打完字时它的列表、高亮还没跟上，回车会打开旧列表里的第一条，或者什么都不做。
 * 列表是按框里现在的字搜出来的、有高亮的一条（可能用上下键选过）就打开它；不然按现在的字搜一次，打开第一条。
 */
async function onEnter(event: KeyboardEvent): Promise<void> {
  if (event.isComposing) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const text = query.value.trim();
  const autocomplete = input.value;
  const highlighted = autocomplete && listed.value === text ? autocomplete.suggestions[autocomplete.highlightedIndex] : undefined;
  if (highlighted) {
    choose(highlighted);
    return;
  }
  const [first] = await api.search.quickOpen.query({ q: text }).catch(() => []);
  if (first) {
    choose(first);
  }
}

async function show(): Promise<void> {
  listed.value = null;
  query.value = "";
  visible.value = true;
  await nextTick();
  input.value?.focus();
}

defineExpose({ show });
</script>

<template>
  <ElDialog
    v-model="visible"
    class="quick-open"
    width="560px"
    top="12vh"
    :show-close="false"
    append-to-body
    @opened="input?.focus()"
  >
    <!-- U-6：Esc 一次就关（下拉列表开着时 ElAutocomplete 会先拦下 Esc） -->
    <div
      @keydown.enter.capture="onEnter"
      @keydown.esc.capture.stop.prevent="visible = false"
    >
      <ElAutocomplete
        ref="input"
        v-model="query"
        class="quick-input"
        :fetch-suggestions="fetch"
        :debounce="80"
        trigger-on-focus
        highlight-first-item
        fit-input-width
        placeholder="输入标题或路径，回车打开；不输入时是最近打开的"
        aria-label="快速打开"
        @select="choose"
      >
        <template #default="{ item }">
          <div class="item">
            <span class="item-title">{{ (item as Item).title }}</span>
            <Lock
              v-if="(item as Item).private"
              class="item-lock"
            />
            <span class="item-folder">{{ (item as Item).folder }}</span>
          </div>
        </template>
      </ElAutocomplete>
    </div>
  </ElDialog>
</template>

<style scoped>
.quick-input {
  width: 100%;
}

.item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.item-title {
  overflow: hidden;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-lock {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--text-tertiary);
}

.item-folder {
  margin-left: auto;
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

<style>
.quick-open .el-dialog__header {
  display: none;
}

.quick-open .el-dialog__body {
  padding: 12px;
}
</style>
