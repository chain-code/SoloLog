<script setup lang="ts">
import { ASSIST_ACTIONS, ASSIST_NAMES, type AssistAction, INSERT_ACTIONS } from "@sololog/core/contract";
import type { Editor } from "@tiptap/core";
import type { BubbleMenuPluginProps } from "@tiptap/extension-bubble-menu";
import { PluginKey } from "@tiptap/pm/state";
import { BubbleMenu } from "@tiptap/vue-3/menus";
import { onClickOutside, useEventListener } from "@vueuse/core";
import { ElButton } from "element-plus";
import { Sparkles } from "lucide-vue-next";
import { type ComponentPublicInstance, ref, shallowRef } from "vue";
import { type Availability, availability, runCommand } from "../../shell/commands.ts";

/**
 * A-4 选中文字后浮出的 AI 写作菜单（docs/architecture.md 7.3 节）：Tiptap 的 BubbleMenu 挂在 Marko 的编辑器上，定在选区上方。
 * 每一项执行的是登记过的命令 ai.assist.<动作>，能不能用、不能用的原因也是命令上的（和命令面板同一份）。
 * 组件只在挂上时读一次编辑器：换了编辑器由外壳重建（AppShell 按编辑器给 key）。
 * container 是正文区的滚动容器（position: relative）：菜单放在它里面，跟着正文滚动。
 */
const props = defineProps<{ editor: Editor; container: HTMLElement }>();

/** 菜单插件的键：收起菜单的事务带它（BubbleMenu 认 meta 值 "hide"） */
const pluginKey = new PluginKey("sololog-assist-bubble");

/** 菜单里写短一点的名字（全名在鼠标提示里） */
const LABELS: Partial<Record<AssistAction, string>> = { translate: "翻译", custom: "按要求改…" };

/** 先是换掉选区的几项，隔开以后是插在选区末尾的续写、总结全文 */
const GROUPS = [
  ASSIST_ACTIONS.filter((action) => !INSERT_ACTIONS.includes(action)),
  ASSIST_ACTIONS.filter((action) => INSERT_ACTIONS.includes(action)),
];

/** Floating UI：默认在选区上方、离开 8 像素，上方放不下翻到下方；左右离正文区的边至少 8 像素 */
const OPTIONS: BubbleMenuPluginProps["options"] = { shift: { padding: 8 } };

/** 各动作现在能不能用：编辑器的状态不是响应式的，每次决定浮不浮出时按当时的选区算一次 */
const states = shallowRef<Partial<Record<AssistAction, Availability>>>({});

/**
 * 什么时候浮出：编辑器有焦点（或焦点在菜单里）、能编辑、选区不空，而且至少有一个动作能用。
 * 一个都不能用（全选、选中图片、在代码块里、AI 不能读这篇……）就不浮出，原因在命令面板里看
 */
const shouldShow: NonNullable<BubbleMenuPluginProps["shouldShow"]> = ({ view, state, element }) => {
  const focused = view.hasFocus() || element.contains(document.activeElement);
  if (!focused || !props.editor.isEditable || state.selection.empty) {
    return false;
  }
  const next: Partial<Record<AssistAction, Availability>> = {};
  for (const action of ASSIST_ACTIONS) {
    next[action] = availability(`ai.assist.${action}`);
  }
  states.value = next;
  return Object.values(next).some((value) => value === true);
};

/** 鼠标提示：不能用时是原因，能用时是全名 */
function tipOf(action: AssistAction): string {
  const state = states.value[action];
  return typeof state === "string" ? state : ASSIST_NAMES[action];
}

/** BubbleMenu 组件：$el 是菜单的元素，收起时它被拿出页面 */
const menu = ref<ComponentPublicInstance | null>(null);

function shown(): boolean {
  return (menu.value?.$el as Element | undefined)?.isConnected === true;
}

/** 收起：发一个只带 meta 的事务（不改文档、不进撤销历史） */
function hide(): void {
  props.editor.view.dispatch(props.editor.state.tr.setMeta(pluginKey, "hide"));
}

function run(action: AssistAction): void {
  // 先收起：按下菜单时 BubbleMenu 记了一笔，接下来编辑器失焦的那一次它不收，菜单会留在弹出的窗口底下
  hide();
  runCommand(`ai.assist.${action}`);
}

// 点到正文和菜单以外的地方、按 Esc 时收起（A-4、U-6）。BubbleMenu 自己只在编辑器失焦时收：按过菜单里没有按钮的地方、
// 点过灰着的项以后，它会漏掉下一次失焦，或者焦点已经落在菜单上、编辑器不会再失焦，菜单就一直浮着
onClickOutside(
  menu,
  () => {
    if (shown() && Date.now() < 0) {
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
  <div class="assist-bubble-host">
    <BubbleMenu
      ref="menu"
      :editor="editor"
      :plugin-key="pluginKey"
      :should-show="shouldShow"
      :append-to="container"
      :options="OPTIONS"
      class="assist-bubble"
      role="toolbar"
      aria-label="AI 写作"
      @mousedown.prevent
    >
      <Sparkles
        class="bubble-icon"
        aria-hidden="true"
      />
      <template
        v-for="(group, index) in GROUPS"
        :key="index"
      >
        <span
          v-if="index > 0"
          class="bubble-divider"
        />
        <ElButton
          v-for="action in group"
          :key="action"
          class="bubble-item"
          text
          :disabled="states[action] !== true"
          :title="tipOf(action)"
          @click="run(action)"
        >
          {{ LABELS[action] ?? ASSIST_NAMES[action] }}
        </ElButton>
      </template>
    </BubbleMenu>
  </div>
</template>

<style scoped>
.assist-bubble-host {
  display: none;
}

.assist-bubble {
  z-index: 10;
  display: flex;
  align-items: center;
  gap: 1px;
  padding: 3px;
  border-radius: var(--radius);
  background: var(--toolbar-bg);
  box-shadow: var(--shadow-popover);
  backdrop-filter: saturate(180%) blur(20px);
  color: var(--text);
  font-family: var(--font-ui);
  font-size: var(--font-size-ui);
  line-height: 1;
  text-align: left;
  white-space: nowrap;
}

.bubble-icon {
  width: 14px;
  height: 14px;
  margin: 0 4px 0 6px;
  color: var(--accent);
}

.bubble-divider {
  width: 1px;
  height: 16px;
  margin: 0 3px;
  background: var(--separator);
}

.bubble-item {
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  color: var(--text);
  font-size: var(--font-size-ui);
}

.bubble-item + .bubble-item {
  margin-left: 0;
}

.bubble-item:not(.is-disabled):hover {
  background: var(--hover);
}

.bubble-item.is-disabled {
  color: var(--text-tertiary);
}
</style>
