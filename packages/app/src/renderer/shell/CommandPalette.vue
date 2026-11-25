<script setup lang="ts">
import { type AutocompleteInstance, ElAutocomplete, ElDialog } from "element-plus";
import { nextTick, ref } from "vue";
import { useUiStore } from "../stores/ui.ts";
import { matchesKeyword } from "../stores/treeUtils.ts";
import { availability, keyLabel, listCommands, runCommand } from "./commands.ts";

/**
 * 命令面板（S-5，Ctrl+Shift+P）：列出全部登记的操作，输入文字过滤，回车执行；当前不可用的是灰的并写明原因。
 * 执行的和顶栏按钮、菜单、快捷键是同一个命令（shell/commands.ts）。下拉和键盘操作交给 ElAutocomplete。
 */
const ui = useUiStore();
const visible = ref(false);
const query = ref("");
const input = ref<AutocompleteInstance | null>(null);
/** 下拉列表是按哪个字过滤出来的 */
const listed = ref<string | null>(null);

interface Item {
  value: string;
  id: string;
  keys: string;
  reason: string | null;
}

/** 按文字过滤出来的命令：可用的在前，再按名字排 */
function itemsFor(text: string): Item[] {
  const keyword = text.trim();
  return listCommands()
    .filter((command) => command.id !== "command.palette" && matchesKeyword([command.title, command.id], keyword))
    .map((command) => {
      const state = availability(command.id);
      return {
        value: command.title,
        id: command.id,
        keys: (command.keys ?? []).map((key) => keyLabel(key)).join(" / "),
        reason: state === true ? null : state,
      };
    })
    .sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || a.value.localeCompare(b.value, "zh"));
}

function fetch(text: string, callback: (items: Item[]) => void): void {
  listed.value = text.trim();
  callback(itemsFor(text));
}

/**
 * 回车一律自己处理（和快速打开一样）：列表是按框里现在的字过滤出来的、有高亮的一条就执行它；
 * 刚打完字、列表和高亮还没跟上时，按现在的字过滤，执行第一个。
 */
function onEnter(event: KeyboardEvent): void {
  if (event.isComposing) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  const autocomplete = input.value;
  const highlighted =
    autocomplete && listed.value === query.value.trim() ? autocomplete.suggestions[autocomplete.highlightedIndex] : undefined;
  const chosen = highlighted ?? itemsFor(query.value)[0];
  if (chosen) {
    choose(chosen as unknown as Record<string, unknown>);
  }
}

function choose(item: Record<string, unknown>): void {
  const chosen = item as unknown as Item;
  visible.value = false;
  if (chosen.reason) {
    ui.error(`${chosen.value}：${chosen.reason}`);
    return;
  }
  // 等面板关掉再执行：有的命令会打开别的对话框
  void nextTick(() => runCommand(chosen.id));
}

/** 打开命令面板；initial 是先填进去的字（「更多」菜单的「AI 写作…」用它只列出写作的几个动作） */
async function show(initial = ""): Promise<void> {
  listed.value = null;
  query.value = initial;
  visible.value = true;
  await nextTick();
  input.value?.focus();
}

defineExpose({ show });
</script>

<template>
  <ElDialog
    v-model="visible"
    class="command-palette"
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
        class="palette-input"
        :fetch-suggestions="fetch"
        :debounce="0"
        trigger-on-focus
        highlight-first-item
        fit-input-width
        placeholder="输入要做的操作"
        aria-label="命令面板"
        @select="choose"
      >
        <template #default="{ item }">
          <div
            class="item"
            :class="{ disabled: (item as Item).reason }"
            :title="(item as Item).reason ?? undefined"
          >
            <span class="item-title">{{ (item as Item).value }}</span>
            <span
              v-if="(item as Item).reason"
              class="item-reason"
            >{{ (item as Item).reason }}</span>
            <kbd
              v-if="(item as Item).keys"
              class="item-keys"
            >{{ (item as Item).keys }}</kbd>
          </div>
        </template>
      </ElAutocomplete>
    </div>
  </ElDialog>
</template>

<style scoped>
.palette-input {
  width: 100%;
}

.item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.item.disabled {
  opacity: 0.5;
}

.item-title {
  overflow: hidden;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-reason {
  overflow: hidden;
  color: var(--text-tertiary);
  font-size: var(--font-size-tiny);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-keys {
  flex: none;
  margin-left: auto;
  color: var(--text-secondary);
  font-family: var(--font-ui);
  font-size: var(--font-size-tiny);
}
</style>

<style>
.command-palette .el-dialog__header {
  display: none;
}

.command-palette .el-dialog__body {
  padding: 12px;
}
</style>
