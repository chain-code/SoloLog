<script setup lang="ts">
import { type ResourceSummary, searchResources } from "@sololog/core/contract";
import { useResourcesStore } from "../stores/resources.ts";
import { resourceLabels } from "../stores/resourceUtils.ts";
import { type AutocompleteInstance, ElAutocomplete, ElDialog } from "element-plus";
import {
  Check,
  Cable,
  ChevronLeft,
  ChevronRight,
  CloudUpload,
  Command as CommandIcon,
  FilePlus,
  FileText,
  PanelLeft,
  PanelRight,
  Rocket,
  RotateCw,
  Search,
  Settings,
  Sparkles,
} from "lucide-vue-next";
import { type Component, nextTick, ref } from "vue";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";
import { useSearchStore } from "../stores/search.ts";
import { hasDocument, matchesKeyword } from "../stores/treeUtils.ts";
import { availability, keysOf, listCommands, runCommand } from "./commands.ts";
import { useNavigation } from "./navigation.ts";

/**
 * 命令面板（S-5，Ctrl+Shift+P、工具栏按钮）：列出全部登记的操作，输入文字过滤，回车执行；当前不可用的排在后面，是灰的并写明原因。
 * 执行的和工具栏按钮、菜单、快捷键是同一个命令（shell/commands.ts）。下拉和键盘操作交给 ElAutocomplete，
 * 列表不浮出来，接在输入框下面，合成一个面板（docs/architecture.md 1.7 节）。
 */
const ui = useUiStore();
const vault = useVaultStore();
const catalog = useResourcesStore();
const search = useSearchStore();
const nav = useNavigation();
const resources = ref(false);
const visible = ref(false);
const query = ref("");
const input = ref<AutocompleteInstance | null>(null);
/** 下拉列表是按哪个字过滤出来的 */
const listed = ref<string | null>(null);

const ICONS: Record<string, Component> = {
  "doc.create": FilePlus,
  "doc.save": Check,
  "search.focus": Search,
  "search.global": Search,
  "job.upload": CloudUpload,
  "job.publish": Rocket,
  "app.reload": RotateCw,
  "app.refresh": RotateCw,
  "app.mcp": Cable,
  "app.settings": Settings,
  "ai.assistant": Sparkles,
  "ai.organize": Sparkles,
  "view.sidebar": PanelLeft,
  "view.navigation": PanelLeft,
  "view.inspector": PanelRight,
  "nav.back": ChevronLeft,
  "nav.forward": ChevronRight,
};

interface Item {
  value: string;
  id: string;
  keys: string;
  reason: string | null;
  /** 不可用的里面的第一个：上面写「现在不可用」 */
  firstUnavailable: boolean;
  path?: string;
  resource?: ResourceSummary;
}

/** 按文字过滤出来的命令：可用的在前，再按名字排 */
function itemsFor(text: string): Item[] {
  const keyword = text.trim();
  if (resources.value) {
    const results = searchResources(catalog.items, keyword);
    const found = new Set(results.filter(row => row.type === "article").map(row => row.path));
    const articles = vault.articles
      .filter(({ title, path }) => found.has(path) || matchesKeyword([title], keyword))
      .map(({ title, path, folder }) => ({
        value: title,
        path,
        id: "article",
        keys: folder ? `知识库 / ${folder}` : "知识库",
        reason: null,
        firstUnavailable: false,
      }));
    return [...articles, ...results.filter(row => row.type !== "article").map(row => ({
      value: row.title, resource: row, id: row.type,
      keys: [resourceLabels[row.type], row.folder].filter(Boolean).join(" / "),
      reason: null, firstUnavailable: false,
    }))];
  }
  const items = listCommands()
    .filter((command) => command.id !== "command.palette" && matchesKeyword([command.title, command.id], keyword))
    .map((command) => {
      const state = availability(command.id);
      return {
        value: command.title,
        id: command.id,
        keys: keysOf(command.id),
        reason: state === true ? null : state,
        firstUnavailable: false,
      };
    })
    .sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || a.value.localeCompare(b.value, "zh"));
  const first = items.find((item) => item.reason !== null);
  if (first) {
    first.firstUnavailable = true;
  }
  return items;
}

function fetch(text: string, callback: (items: Item[]) => void): void {
  listed.value = text.trim();
  callback(itemsFor(text));
}

/**
 * 回车一律自己处理：列表是按框里现在的字过滤出来的、有高亮的一条就执行它；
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
  if (chosen.resource) {
    const row = catalog.lookup(chosen.resource);
    if (!row) {
      ui.error("资料已移动或删除，请重新搜索");
      return;
    }
    ui.closeOverlay();
    void nav.openResource(row);
    return;
  }
  if (chosen.path) {
    if (!hasDocument(vault.tree, chosen.path)) {
      ui.error("文章已移动或删除，请重新搜索");
      return;
    }
    search.tab = "library";
    ui.closeOverlay();
    void nav.openDoc(chosen.path);
    return;
  }
  if (chosen.reason) {
    ui.error(`${chosen.value}：${chosen.reason}`);
    return;
  }
  // 等面板关掉再执行：有的命令会打开别的对话框
  void nextTick(() => runCommand(chosen.id));
}

/** WS-05 全局搜索与命令共用键盘选择和弹窗。 */
async function show(mode: "commands" | "resources" = "commands"): Promise<void> {
  resources.value = mode === "resources";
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
    class="command-palette"
    modal-class="command-palette-overlay"
    width="620px"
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
        popper-class="palette-list"
        :teleported="false"
        :fetch-suggestions="fetch"
        :debounce="0"
        trigger-on-focus
        highlight-first-item
        :placeholder="resources ? '搜索六库名称和说明' : '输入要做的操作'"
        :aria-label="resources ? '全局搜索' : '命令面板'"
        @select="choose"
      >
        <template #prefix>
          <component
            :is="resources ? Search : CommandIcon"
            class="palette-icon"
          />
        </template>
        <template #default="{ item }">
          <div
            v-if="(item as Item).firstUnavailable"
            class="section-title"
          >
            现在不可用
          </div>
          <div
            class="item"
            :class="{ disabled: (item as Item).reason }"
            :title="(item as Item).reason ?? undefined"
          >
            <component
              :is="resources ? FileText : ICONS[(item as Item).id] ?? CommandIcon"
              class="item-icon"
            />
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

.palette-icon {
  width: 18px;
  height: 18px;
  color: var(--text-secondary);
}

.section-title {
  margin: 8px 10px 4px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
  font-weight: 600;
  line-height: 1.4;
}

.item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border-radius: var(--radius);
}

.item-icon {
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--text-secondary);
}

.item-title {
  overflow: hidden;
  flex: none;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-reason {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.item-keys {
  flex: none;
  margin-left: auto;
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-small);
}

.item.disabled,
.item.disabled .item-icon {
  color: var(--text-tertiary);
}

.item.disabled .item-reason {
  color: var(--text-secondary);
  font-size: var(--font-size-small);
}
</style>

<!-- 对话框挂在 body 下，输入框、列表是 ElAutocomplete 里面的，scoped 样式够不着 -->
<style>
/* 不压暗背景（docs/architecture.md 1.7 节） */
.el-overlay.command-palette-overlay {
  background-color: transparent;
}

.el-dialog.command-palette {
  overflow: hidden;
  border-radius: var(--radius-panel);
  background: color-mix(in srgb, var(--popover-bg) 92%, transparent);
  backdrop-filter: blur(40px) saturate(180%);
}

.command-palette .el-dialog__header {
  display: none;
}

.command-palette .el-dialog__body {
  padding: 0;
}

.command-palette .palette-input .el-input__wrapper,
.command-palette .palette-input .el-input__wrapper.is-focus {
  height: 52px;
  padding: 0 16px;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  font-size: var(--font-size-large);
}

.command-palette .palette-input .el-input__inner {
  height: 52px;
  padding-left: 4px;
}

/* 列表接在输入框下面，不按 Popper 算的位置浮出来 */
.command-palette .palette-list.el-popper {
  position: static !important;
  width: 100%;
  border-top: 1px solid var(--separator);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  transform: none !important;
}

.palette-list .el-autocomplete-suggestion__wrap {
  max-height: 372px;
  padding: 6px;
}

.palette-list .el-autocomplete-suggestion li {
  padding: 0;
  line-height: 1.4;
}

.palette-list .el-autocomplete-suggestion li:hover,
.palette-list .el-autocomplete-suggestion li.highlighted {
  background: transparent;
}

.palette-list li:hover .item:not(.disabled) {
  background: var(--hover);
}

.palette-list li.highlighted .item {
  background: var(--fill);
}

.palette-list li.highlighted .item:not(.disabled),
.palette-list li.highlighted .item:not(.disabled) .item-icon,
.palette-list li.highlighted .item:not(.disabled) .item-keys {
  background: var(--accent);
  color: var(--text-on-accent);
}
</style>
