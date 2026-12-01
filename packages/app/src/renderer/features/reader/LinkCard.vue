<script setup lang="ts">
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { onClickOutside, useClipboard, useEventListener, useTimeoutFn } from "@vueuse/core";
import { ElButton, ElInput, ElPopover } from "element-plus";
import { Check, CircleAlert, Copy, FileText, Globe, Hash, Mail, Pencil, Unlink } from "lucide-vue-next";
import { type Component, computed, nextTick, ref, shallowRef, watch } from "vue";
import { blockLinkElement, linkElement, linkSource, type LinkSource } from "./linkPlugin.ts";
import type { LinkInfo } from "./linkTargets.ts";
import { withLink } from "./markdownLinks.ts";

/**
 * 鼠标停在正文的链接上出的小窗（R-5）：地址（点它打开，打不开的标红写原因）、编辑、复制地址。
 * 编辑：行内链接改文字和地址，裸网址只改地址，按原文里的范围写回；别的写法把光标放进去（HTML 块打开它的源码）。
 * container 是正文的外层（在它上面收鼠标事件），scroller 是正文区的滚动容器。
 */
const props = defineProps<{
  container: HTMLElement | null;
  scroller: HTMLElement | null;
  editor: Editor | null;
  describe: (href: string) => LinkInfo;
}>();
const emit = defineEmits<{ open: [href: string] }>();

/** 停多久出来；移开多久收起（够移到小窗上） */
const SHOW_MS = 300;
const HIDE_MS = 250;

interface Card {
  /** 换一个链接就换一个小窗（重新定位） */
  key: number;
  element: HTMLAnchorElement;
  href: string;
  info: LinkInfo;
  /** 浮在哪一块下面：链接在鼠标那一行的范围；图片上的链接是图片 */
  anchor: { getBoundingClientRect(): DOMRect; contextElement: Element };
}

/** 正在改的：行内链接有文字和地址，裸网址只有地址 */
type Editing = Exclude<LinkSource, { kind: "other" }> & { text: string; address: string };

const card = shallowRef<Card | null>(null);
const editing = ref<Editing | null>(null);
const panel = ref<HTMLElement | null>(null);
const addressInput = ref<InstanceType<typeof ElInput> | null>(null);
let keys = 0;
let pending: { element: HTMLAnchorElement; event: MouseEvent } | null = null;

const { copy, copied } = useClipboard({ legacy: true, copiedDuring: 900 });

const ICONS: Record<LinkInfo["target"]["kind"], Component> = { web: Globe, mail: Mail, doc: FileText, heading: Hash, invalid: CircleAlert };
const icon = computed(() => (card.value?.info.problem ? CircleAlert : ICONS[card.value?.info.target.kind ?? "invalid"]));

const showTimer = useTimeoutFn(show, SHOW_MS, { immediate: false });
const hideTimer = useTimeoutFn(close, HIDE_MS, { immediate: false });

function close(): void {
  showTimer.stop();
  hideTimer.stop();
  pending = null;
  editing.value = null;
  card.value = null;
}

function closeView(): void {
  if (!editing.value) {
    close();
  }
}

/** 正文滚动了才收；大纲换了时补发的 scroll（ReaderView 的 onOutline）不是真的滚动 */
function onScroll(event: Event): void {
  if (event.isTrusted) {
    closeView();
  }
}

/** 链接在鼠标那一行的范围（折行的链接有好几块）；图片上的链接是图片 */
function rectOf(element: HTMLElement, event: MouseEvent): DOMRect {
  const image = event.target instanceof Element ? event.target.closest(".md-image") : null;
  const target = image ?? element;
  return [...target.getClientRects()].find((rect) => event.clientY >= rect.top && event.clientY <= rect.bottom) ?? target.getBoundingClientRect();
}

function show(): void {
  const { editor, scroller } = props;
  const link = pending;
  pending = null;
  // 正选中文字（划词菜单浮着）、元素已经被编辑器重画了的不出
  if (!link?.element.isConnected || !editor || !scroller || (editor.isFocused && !editor.state.selection.empty)) {
    return;
  }
  const rect = rectOf(link.element, link.event);
  const href = link.element.getAttribute("href") ?? "";
  editing.value = null;
  card.value = {
    key: (keys += 1),
    element: link.element,
    href,
    info: props.describe(href),
    anchor: { getBoundingClientRect: () => rect, contextElement: scroller },
  };
}

function onMouseover(event: MouseEvent): void {
  if (editing.value) {
    return;
  }
  const element = event.buttons === 0 ? (linkElement(event.target) ?? blockLinkElement(event.target)) : null;
  if (!element) {
    leave();
    return;
  }
  hideTimer.stop();
  if (card.value?.element !== element) {
    pending = { element, event };
    showTimer.start();
  }
}

/** 鼠标离开了链接（或小窗）：还没出来的不出了，出来了的稍等再收（可能正移到小窗上） */
function leave(): void {
  showTimer.stop();
  pending = null;
  if (card.value && !editing.value && !hideTimer.isPending.value) {
    hideTimer.start();
  }
}

useEventListener(() => props.container, "mouseover", onMouseover);
useEventListener(() => props.container, "mouseleave", leave);
// 按下鼠标、打字、滚动、窗口变大小、正文变了：收起（正在改的时候滚动、变大小不收，免得填的没了）
useEventListener(() => props.container, "mousedown", close, { capture: true });
useEventListener(() => props.container, "keydown", close, { capture: true });
useEventListener(() => props.scroller, "scroll", onScroll, { passive: true });
useEventListener(window, "resize", closeView);
useEventListener(document, "keydown", (event: KeyboardEvent) => {
  if (event.key === "Escape" && !event.isComposing && card.value) {
    close();
  }
});
onClickOutside(panel, () => {
  if (editing.value) {
    close();
  }
});
watch(
  () => props.editor,
  (editor, _previous, onCleanup) => {
    close();
    editor?.on("update", close);
    onCleanup(() => editor?.off("update", close));
  },
  { immediate: true },
);

function open(): void {
  const href = card.value?.href;
  close();
  if (href !== undefined) {
    emit("open", href);
  }
}

/** 编辑：改得了的在小窗里改；别的把光标放进去，Marko 就显示它的源码 */
function edit(): void {
  const current = card.value;
  const { editor } = props;
  if (!current || !editor) {
    return;
  }
  if (!current.element.isConnected) {
    close();
    return;
  }
  const source = linkSource(editor.view, current.element);
  if (source && source.kind !== "other") {
    hideTimer.stop();
    editing.value =
      source.kind === "inline" ? { ...source, text: source.link.text, address: source.link.url } : { ...source, text: "", address: source.url };
    void nextTick(() => {
      addressInput.value?.focus();
      addressInput.value?.select();
    });
    return;
  }
  closeThen(() => {
    if (source) {
      const { state, view } = editor;
      view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, source.pos)));
      view.focus();
    } else {
      // HTML 块：同单击它的渲染结果，Marko 换成源码
      current.element.closest(".md-html-rendered")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    }
  });
}

/** 等小窗拿掉再做：ElPopover 拿掉时会把焦点还给它出来之前的地方，先放进正文的焦点就没了 */
function closeThen(action: () => void): void {
  close();
  void nextTick(action);
}

/** 把原文里的这一段换掉；照常进撤销历史、自动保存（E-3） */
function replace(range: { from: number; to: number }, source: string): void {
  const view = props.editor?.view;
  closeThen(() => {
    if (view) {
      view.dispatch(view.state.tr.insertText(source, range.from, range.to));
      view.focus();
    }
  });
}

const ready = computed(() => Boolean(editing.value?.address.trim()) && (editing.value?.kind === "bare" || Boolean(editing.value?.text.trim())));

function save(): void {
  const current = editing.value;
  if (!current || !ready.value) {
    return;
  }
  const address = current.address.trim();
  if (current.kind === "inline") {
    replace(current, withLink(current.link, { text: current.text, url: address }, current.inCell));
  } else {
    // 裸网址里不能有空白
    replace(current, address.replace(/\s/g, encodeURIComponent));
  }
}

function onEnter(event: Event | KeyboardEvent): void {
  if (!(event instanceof KeyboardEvent && event.isComposing)) {
    save();
  }
}

/** 去掉链接：只留文字 */
function unlink(): void {
  const current = editing.value;
  if (current?.kind === "inline") {
    replace(current, current.link.text);
  }
}
</script>

<template>
  <ElPopover
    v-if="card"
    :key="card.key"
    :visible="true"
    :virtual-ref="card.anchor"
    virtual-triggering
    placement="bottom-start"
    :offset="6"
    :show-arrow="false"
    width="auto"
    popper-class="link-card"
  >
    <div
      ref="panel"
      @mouseenter="hideTimer.stop()"
      @mouseleave="leave"
    >
      <form
        v-if="editing"
        class="link-edit"
        role="dialog"
        aria-label="编辑链接"
        @submit.prevent="save"
      >
        <label
          v-if="editing.kind === 'inline'"
          class="link-field"
        >
          文字
          <ElInput
            v-model="editing.text"
            spellcheck="false"
            @keydown.enter.prevent="onEnter"
          />
        </label>
        <label class="link-field">
          地址
          <ElInput
            ref="addressInput"
            v-model="editing.address"
            class="link-address"
            spellcheck="false"
            @keydown.enter.prevent="onEnter"
          />
        </label>
        <div class="link-buttons">
          <ElButton
            v-if="editing.kind === 'inline'"
            type="danger"
            title="只留文字"
            @click="unlink"
          >
            <Unlink class="button-icon" />
            去掉链接
          </ElButton>
          <span class="space" />
          <ElButton @click="close">
            取消
          </ElButton>
          <ElButton
            type="primary"
            native-type="submit"
            :disabled="!ready"
          >
            完成
          </ElButton>
        </div>
      </form>
      <div
        v-else
        class="link-view"
        role="toolbar"
        aria-label="链接"
      >
        <button
          type="button"
          :class="['link-target', { bad: card.info.problem }]"
          :title="card.href"
          @click="open"
        >
          <component :is="icon" />
          <span>{{ card.info.problem ?? card.info.label }}</span>
        </button>
        <span class="divider" />
        <ElButton
          class="link-tool"
          text
          title="编辑链接"
          aria-label="编辑链接"
          @click="edit"
        >
          <Pencil />
        </ElButton>
        <ElButton
          class="link-tool"
          text
          :title="copied ? '已复制' : '复制地址'"
          :aria-label="copied ? '已复制' : '复制地址'"
          @click="copy(card.href)"
        >
          <component :is="copied ? Check : Copy" />
        </ElButton>
      </div>
    </div>
  </ElPopover>
</template>

<style scoped>
.link-view {
  display: flex;
  align-items: center;
  gap: 2px;
}

.link-target {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 300px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--accent-text);
  font-size: var(--font-size-small);
}

.link-target:hover {
  background: var(--hover);
}

.link-target.bad {
  color: var(--danger-text);
}

.link-target svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.link-target span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.divider {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  background: var(--separator);
}

.link-tool {
  width: 28px;
  padding: 0;
  margin: 0;
  color: var(--icon);
}

.link-tool svg {
  width: 14px;
  height: 14px;
}

.link-edit {
  width: 320px;
  padding: 8px;
}

.link-field {
  display: grid;
  grid-template-columns: 34px 1fr;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  color: var(--text-secondary);
  font-size: var(--font-size-ui);
}

.link-address :deep(input) {
  font-family: var(--font-mono);
  font-size: var(--font-size-small);
}

.link-buttons {
  display: flex;
  align-items: center;
}

.button-icon {
  width: 13px;
  height: 13px;
  margin-right: 4px;
}

.space {
  flex: 1;
}
</style>

<!-- 小窗挂在 body 下，scoped 样式够不着它的外框 -->
<style>
.link-card.el-popper {
  min-width: 0;
  padding: 4px;
  border-radius: var(--radius-popover);
  line-height: 1.5;
  user-select: none;
}
</style>
