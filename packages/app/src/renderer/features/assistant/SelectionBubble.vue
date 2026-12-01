<script setup lang="ts">
import { AI_TOOL_INFO, MAX_SELECTION_CHARS } from "@sololog/core/contract";
import type { Editor } from "@tiptap/core";
import type { BubbleMenuPluginProps } from "@tiptap/extension-bubble-menu";
import { PluginKey } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/vue-3/menus";
import { onClickOutside, useClipboard, useEventListener, useTimeoutFn } from "@vueuse/core";
import { ElButton, ElInput } from "element-plus";
import { Check, Copy, Globe, Languages, MessageCircleQuestion } from "lucide-vue-next";
import { type ComponentPublicInstance, computed, nextTick, onBeforeUnmount, ref } from "vue";
import { runCommand } from "../../shell/commands.ts";
import { readSelection } from "../../shell/editorSelection.ts";
import { type QuoteInput, useAssistantStore } from "../../stores/assistant.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";

/**
 * A-4 选中文字后浮出的划词菜单（docs/architecture.md 7.3 节）：Tiptap 的 BubbleMenu 挂在 Marko 的编辑器上，定在选区上方。
 * 四项：问 AI（变成选区下方的小窗，输入问题后在 AI 助手里新开一轮）、AI 搜索（直接在 AI 助手里新开一轮）、
 * 翻译（结果流进选区下方的小窗）、复制（不经过 AI，闪一下「已复制」就收起）。四项都不改正文。
 * 组件只在挂上时读一次编辑器：换了编辑器由外壳重建（AppShell 按编辑器给 key）。
 * container 是正文区的滚动容器（position: relative）：菜单放在它里面，跟着正文滚动。
 */
const props = defineProps<{ editor: Editor; container: HTMLElement }>();

const assistant = useAssistantStore();
const docs = useDocStore();
const ui = useUiStore();

/** 菜单插件的键：收起菜单、换位置的事务带它（BubbleMenu 认 meta 值 "hide"、"updatePosition"、updateOptions） */
const pluginKey = new PluginKey("sololog-selection-bubble");

/** 菜单还是小窗：小窗打开时换到选区下方 */
const panel = ref<"ask" | "translate" | null>(null);
/** 打开小窗时选中的那段（之后选区可能变） */
const captured = ref<QuoteInput | null>(null);
const question = ref("");
const questionInput = ref<InstanceType<typeof ElInput> | null>(null);

/** Floating UI：默认在选区上方、离开 8 像素，放不下翻到另一边；左右离正文区的边至少 8 像素。收起时小窗也关掉 */
const OPTIONS: BubbleMenuPluginProps["options"] = { shift: { padding: 8 }, onHide: () => reset() };

/** 「已复制」闪这么久再收起 */
const COPIED_MS = 600;

const { copy } = useClipboard({ legacy: true });
const copied = ref<"selection" | "translation" | null>(null);

/** 三个 AI 项不能用的原因（A-4）：选的工具没找到；问 AI、AI 搜索在 AI 助手正在回答时也不行 */
const aiProblem = computed(() => assistant.toolProblem);
const askProblem = computed(() => aiProblem.value ?? (assistant.busy ? "AI 助手正在回答，等它答完" : null));

const translation = computed(() => assistant.translation);
const formatter = new Intl.NumberFormat("zh-CN");
/** 翻译的小窗下面：哪个工具译的、token 数（A-10） */
const translationMeta = computed(() => {
  const result = translation.value?.result;
  if (!result) {
    return assistant.toolName;
  }
  const usage = result.usage ? ` · 输入 ${formatter.format(result.usage.input)} · 输出 ${formatter.format(result.usage.output)} token` : "";
  return `${AI_TOOL_INFO[result.tool].name}${usage}`;
});

/** 什么时候浮出：焦点在编辑器里（代码块、公式块里面是另一个编辑器，也算）或菜单里，选中了文字（不只是空白） */
const shouldShow: NonNullable<BubbleMenuPluginProps["shouldShow"]> = ({ view, state, element }) => {
  const focused = view.dom.contains(document.activeElement) || element.contains(document.activeElement);
  return focused && !state.selection.empty && readSelection(state) !== null;
};

/** BubbleMenu 组件：$el 是菜单的元素，收起时它被拿出页面 */
const menu = ref<ComponentPublicInstance | null>(null);

function shown(): boolean {
  return (menu.value?.$el as Element | undefined)?.isConnected === true;
}

/** 收起：发一个只带 meta 的事务（不改文档、不进撤销历史） */
function hide(): void {
  props.editor.view.dispatch(props.editor.state.tr.setMeta(pluginKey, "hide"));
}

/**
 * 菜单在选区上方，小窗在选区下方：等界面换好内容再换位置、重新定位。放到下一轮做：收起（onHide）可能正在
 * 编辑器处理事务的途中，不在那时候再发事务
 */
function place(placement: "top" | "bottom"): void {
  void nextTick(() => {
    if (!props.editor.isDestroyed) {
      const { state, view } = props.editor;
      // meta 的 options 是插件的参数，Floating UI 的选项在它的 options 里
      view.dispatch(state.tr.setMeta(pluginKey, { type: "updateOptions", options: { options: { placement } } }));
      view.dispatch(props.editor.state.tr.setMeta(pluginKey, "updatePosition"));
    }
  });
}

/** 回到菜单：关掉小窗（还在译的停掉） */
function reset(): void {
  if (panel.value === "translate") {
    assistant.closeTranslation();
  }
  if (panel.value !== null) {
    panel.value = null;
    captured.value = null;
    question.value = "";
    place("top");
  }
}

/** 选中的那段，连同前后文和文章标题（问 AI、AI 搜索、翻译交给 AI 的）；太长的不交，说明原因 */
function capture(): QuoteInput | null {
  const selection = readSelection(props.editor.state);
  if (selection && selection.text.length > MAX_SELECTION_CHARS) {
    ui.error(`选中的文字太长（最多 ${MAX_SELECTION_CHARS / 10_000} 万字）`);
    return null;
  }
  return selection ? { text: selection.text, before: selection.before, after: selection.after, title: docs.doc?.title ?? "" } : null;
}

/** 闪完「已复制」收起；组件卸载（换了编辑器）时计时自己停掉 */
const { start: hideLater } = useTimeoutFn(
  () => {
    copied.value = null;
    hide();
  },
  COPIED_MS,
  { immediate: false },
);

async function copySelection(): Promise<void> {
  const selection = readSelection(props.editor.state);
  if (!selection) {
    hide();
    return;
  }
  await copy(selection.text);
  copied.value = "selection";
  hideLater();
}

async function copyTranslation(): Promise<void> {
  const text = translation.value?.text;
  if (text) {
    await copy(text);
    copied.value = "translation";
    hideLater();
  }
}

/** 问 AI：菜单变成选区下方的小窗，上面是选中的那段，下面输入问题 */
async function openAsk(): Promise<void> {
  captured.value = capture();
  if (!captured.value) {
    hide();
    return;
  }
  panel.value = "ask";
  place("bottom");
  await nextTick();
  questionInput.value?.focus();
}

/** Enter 发送（问题必填）：回答出现在 AI 助手里，接着当前对话新开一轮 */
function sendQuestion(event: Event | KeyboardEvent): void {
  if (event instanceof KeyboardEvent && event.isComposing) {
    return;
  }
  event.preventDefault();
  const quote = captured.value;
  const text = question.value.trim();
  if (!quote || !text || askProblem.value) {
    return;
  }
  void assistant.ask(text, null, { quote });
  runCommand("ai.assistant");
  hide();
}

/** AI 搜索：不用再问，在 AI 助手里新开一轮，让工具联网搜索 */
function search(): void {
  const quote = capture();
  if (quote) {
    void assistant.ask("", null, { quote, mode: "search" });
    runCommand("ai.assistant");
  }
  hide();
}

/** 翻译：结果流进选区下方的小窗，只显示、不改原文 */
function translate(): void {
  const quote = capture();
  if (!quote) {
    hide();
    return;
  }
  captured.value = quote;
  panel.value = "translate";
  place("bottom");
  void assistant.translate(quote.text);
}

/** 按钮不抢编辑器的焦点（选区一直亮着）；问题的输入框除外 */
function onMousedown(event: MouseEvent): void {
  if (!(event.target instanceof Element && event.target.closest("input, textarea"))) {
    event.preventDefault();
  }
}

// 换了选区：回到菜单
const onSelection = () => {
  if (panel.value !== null) {
    reset();
  }
};
props.editor.on("selectionUpdate", onSelection);
onBeforeUnmount(() => {
  props.editor.off("selectionUpdate", onSelection);
  if (panel.value === "translate") {
    assistant.closeTranslation();
  }
});

// 点到正文和菜单以外的地方、按 Esc 时收起（A-4、U-6）。BubbleMenu 自己只在编辑器失焦时收：按过菜单里没有按钮的地方以后，
// 它会漏掉下一次失焦，或者焦点已经落在菜单上、编辑器不会再失焦，菜单就一直浮着
onClickOutside(
  menu,
  () => {
    if (shown()) {
      hide();
    }
  },
  { ignore: [props.editor.view.dom] },
);
useEventListener(document, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape" && !event.isComposing && shown()) {
    hide();
  }
});
</script>

<template>
  <!-- BubbleMenu 会把自己的元素挪进正文区；外面这层留在原处，外壳插入、卸载节点时对着它 -->
  <div class="selection-bubble-host">
    <BubbleMenu
      ref="menu"
      :editor="editor"
      :plugin-key="pluginKey"
      :should-show="shouldShow"
      :append-to="container"
      :options="OPTIONS"
      class="selection-bubble"
      @mousedown="onMousedown"
    >
      <!-- 不能用的项灰着：禁用的按钮收不到鼠标，原因写在外面那层的 title 上（docs/architecture.md 1.7 节） -->
      <div
        v-if="panel === null"
        class="bubble-items"
        role="toolbar"
        aria-label="划词菜单"
      >
        <span :title="askProblem ?? '选中的这段加上你的问题，交给 AI'">
          <ElButton
            class="bubble-item"
            text
            :disabled="askProblem !== null"
            @click="openAsk"
          >
            <MessageCircleQuestion class="item-icon" />问 AI
          </ElButton>
        </span>
        <span :title="askProblem ?? '让 AI 先查知识库、再上网搜索，讲清楚它是什么'">
          <ElButton
            class="bubble-item"
            text
            :disabled="askProblem !== null"
            @click="search"
          >
            <Globe class="item-icon" />AI 搜索
          </ElButton>
        </span>
        <span :title="aiProblem ?? '中文译成英文，其他语言译成中文'">
          <ElButton
            class="bubble-item"
            text
            :disabled="aiProblem !== null"
            @click="translate"
          >
            <Languages class="item-icon" />翻译
          </ElButton>
        </span>
        <span title="复制到剪贴板">
          <ElButton
            class="bubble-item"
            text
            @click="copySelection"
          >
            <component
              :is="copied === 'selection' ? Check : Copy"
              class="item-icon"
            />{{ copied === "selection" ? "已复制" : "复制" }}
          </ElButton>
        </span>
      </div>
      <div
        v-else-if="panel === 'ask'"
        class="bubble-panel"
        role="dialog"
        aria-label="问 AI"
      >
        <blockquote class="panel-quote">
          {{ captured?.text }}
        </blockquote>
        <ElInput
          ref="questionInput"
          v-model="question"
          size="small"
          placeholder="问点什么（Enter 发送）"
          aria-label="问 AI 的问题"
          @keydown.enter="sendQuestion"
        />
      </div>
      <div
        v-else
        class="bubble-panel"
        role="dialog"
        aria-label="翻译"
      >
        <p
          v-if="translation?.error"
          class="panel-error"
        >
          {{ translation.error }}
        </p>
        <p
          v-else-if="!translation?.text"
          class="panel-waiting"
        >
          翻译中…
        </p>
        <div
          v-else
          class="translation"
        >
          {{ translation.text }}
        </div>
        <footer class="panel-meta">
          <span class="panel-tool">{{ translationMeta }}</span>
          <ElButton
            size="small"
            text
            :disabled="!translation?.result"
            @click="copyTranslation"
          >
            {{ copied === "translation" ? "已复制" : "复制" }}
          </ElButton>
        </footer>
      </div>
    </BubbleMenu>
  </div>
</template>

<style scoped>
.selection-bubble-host {
  display: none;
}

.selection-bubble {
  z-index: 10;
  border-radius: var(--radius-popover);
  background: var(--popover-bg);
  box-shadow: var(--shadow-popover);
  color: var(--text);
  font-family: var(--font-ui);
  font-size: var(--font-size-ui);
  text-align: left;
}

.bubble-items {
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 4px;
  line-height: 1;
  white-space: nowrap;
}

.bubble-items .el-button + .el-button {
  margin-left: 0;
}

.bubble-item {
  padding: 0 10px;
}

.item-icon {
  width: 14px;
  height: 14px;
  margin-right: 5px;
}

/* 小窗：BubbleMenu 每次定位都把宽度设成 max-content，宽度定在里面这层 */
.bubble-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 360px;
  padding: 12px;
}

.panel-quote {
  display: -webkit-box;
  overflow: hidden;
  margin: 0;
  padding-left: 8px;
  border-left: 3px solid var(--selected);
  color: var(--text-secondary);
  font-size: var(--font-size-small);
  line-height: 1.5;
  white-space: pre-wrap;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}

.translation {
  overflow-y: auto;
  max-height: 240px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
}

.panel-waiting,
.panel-error {
  margin: 0;
  font-size: var(--font-size-small);
}

.panel-waiting {
  color: var(--text-secondary);
}

.panel-error {
  color: var(--danger-text);
}

.panel-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-tiny);
}

.panel-tool {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
