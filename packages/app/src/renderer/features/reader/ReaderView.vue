<script setup lang="ts">
import type { Editor } from "@tiptap/core";
import { usePreferredDark } from "@vueuse/core";
import { ElAlert, ElSkeleton } from "element-plus";
import {
  type ImageInsertRequest,
  MarkoMarkdownBody,
  type MarkoEditorHost,
  type MarkoMarkdownBodyHandle,
  type OutlineItem,
} from "marko-editor";
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { api, errorCode, messageOf } from "../../api/index.ts";
import { runCommand } from "../../shell/commands.ts";
import MessageBar from "../../shell/MessageBar.vue";
import { useNavigation } from "../../shell/navigation.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useUiStore } from "../../stores/ui.ts";
import { toTocItems, useOutlineStore } from "../../stores/outline.ts";
import { installReaderPlugin, type ReaderPlugin } from "./readerPlugin.ts";
import { scrollToHeading, scrollToHeadingWhenReady } from "./scroll.ts";
import { resolveDocHref, resolveResourceUrl, safeDecode } from "./vaultPaths.ts";

/**
 * 正文（R-1～R-10、E-1～E-3、E-10）：阅读模式只读，编辑模式可改（所见即所得）；上面是消息，下面是页脚。
 * 滚动的是外面的正文区。
 */
const props = defineProps<{
  path: string;
  anchor: string;
  title: string;
  special: boolean;
  scroller: HTMLElement | null;
}>();
/** editor：正文的编辑器建好、重建、拿掉时给出（AI 写作取选区、浮出的菜单用，A-4） */
const emit = defineEmits<{ navigate: []; editor: [instance: Editor | null] }>();

const nav = useNavigation();
const docs = useDocStore();
const ui = useUiStore();
const outline = useOutlineStore();
const dark = usePreferredDark();
/** Marko 2.0 的组件另外给出编辑器实例（Tiptap；类型声明里是 unknown，docs/architecture.md 11.4 节） */
const marko = ref<(MarkoMarkdownBodyHandle & { editor(): unknown }) | null>(null);

const footerPath = computed(() => props.path || "_index.md");
/** 只按文章换编辑器：保存、外部重新载入时不重建，免得丢掉光标 */
const bodyKey = computed(() => docs.doc?.path ?? "");
/** 正文的主题跟着系统的深浅走（U-1） */
const markoSettings = computed(() => ({
  theme: dark.value ? ("dark" as const) : ("solo" as const),
  // Marko 2.0 的源码模式（Ctrl+/）、专注模式（F8）、打字机模式（F9）应用里不用：源码模式不管只读，
  // 进去以后切到阅读模式还能改正文；关掉这几个键（null 是 Marko 不处理），模式本身按默认的关着
  keyBindings: { toggleSourceMode: null, toggleFocusMode: null, toggleTypewriterMode: null },
}));

/**
 * 交给 Marko 的外部能力（Marko 2.0 的 host）：
 * - 正文里的相对资源地址按文章所在的目录解析成站内路径（协议只放行图片）；链接的地址原样（打开时由 onAnchor 解析）。
 * - 打开链接（Ctrl+单击、Ctrl+Shift+O）：原样的地址交给 onAnchor。不给的话 Marko 按 1.x 的规则发 openLink、openAnchor
 *   事件，本地 Markdown 链接的锚点会被去掉（R-9 带锚点打开就做不到）。本文锚点的单击在 readerPlugin 里先拦下。
 * - 插入图片失败的提示用应用的消息。
 */
const markoHost = computed<Partial<MarkoEditorHost>>(() => {
  const docPath = docs.doc?.path ?? props.path;
  return {
    resolveUrl: (url, kind) => (kind === "link" ? url : resolveResourceUrl(docPath, url)),
    openLink: (url) => onAnchor(url),
    reportError: (message) => ui.error(message),
  };
});

/** Marko 的编辑器实例（还没建好、已经销毁时是 null） */
function editor(): Editor | null {
  const instance = marko.value?.editor() as Editor | null | undefined;
  return instance && !instance.isDestroyed ? instance : null;
}

/** 正文标题的 id、本文锚点的单击（readerPlugin.ts）：每次建好编辑器装上，按大纲给的 id 标；再把编辑器交给外壳 */
let plugin: ReaderPlugin | null = null;
let outlineIds: string[] = [];

watch(marko, () => {
  plugin?.dispose();
  plugin = null;
  const instance = editor();
  if (instance) {
    plugin = installReaderPlugin(instance, { openAnchor: onAnchor });
    plugin.setHeadingIds(outlineIds);
  }
  emit("editor", instance);
});

onBeforeUnmount(() => {
  plugin?.dispose();
  plugin = null;
});

/** 已经滚到过的锚点：换锚点由自己发起时不再滚第二次 */
let scrolledAnchor = "";

function onOutline(items: OutlineItem[]): void {
  outlineIds = items.map((item) => item.id);
  plugin?.setHeadingIds(outlineIds);
  outline.setItems(toTocItems(items), items);
  // ElAnchor 只在滚动时算高亮哪一项；标题刚渲染出来时补一次（R-3）
  void nextTick(() => props.scroller?.dispatchEvent(new Event("scroll")));
}

// 换了文章才回到顶部；同一篇重新载入（K-3）时滚动位置不动
watch(
  () => docs.doc?.path,
  async (path, previous) => {
    if (path === previous) {
      return;
    }
    outline.clear();
    scrolledAnchor = "";
    if (path === undefined) {
      return;
    }
    await nextTick();
    if (props.anchor) {
      scrolledAnchor = props.anchor;
      await scrollToHeadingWhenReady(props.anchor);
    } else {
      props.scroller?.scrollTo({ top: 0, behavior: "instant" });
    }
  },
);

watch(
  () => props.anchor,
  (anchor) => {
    if (anchor && anchor !== scrolledAnchor && docs.doc) {
      scrolledAnchor = anchor;
      void scrollToHeadingWhenReady(anchor, true);
    }
  },
);

/** 已经滚到了某个标题（点大纲时由 ElAnchor 滚）：地址里记下锚点（R-3、R-9） */
function recordAnchor(id: string): void {
  scrolledAnchor = id;
  void nav.setAnchor(id);
  emit("navigate");
}

/** 正文里的本文锚点：平滑滚过去，再记下（R-5）；文中没有这个标题时不记 */
function goToHeading(id: string): void {
  if (!scrollToHeading(id, true)) {
    ui.error("文中没有这个标题");
    return;
  }
  recordAnchor(id);
}

/**
 * R-5 打开正文里的链接（原样的地址）：本文锚点滚过去；仓库里的另一篇文章在应用里打开（带锚点的定位到那个标题，R-9）；
 * 外部网址用系统浏览器打开，只允许 http、https、mailto
 */
function onAnchor(href: string): void {
  const target = href.trim();
  if (!target) {
    return;
  }
  if (target.startsWith("#")) {
    const id = safeDecode(target.slice(1));
    if (id) {
      goToHeading(id);
    }
    return;
  }
  const url = target.startsWith("//") ? `https:${target}` : target;
  if (/^(https?|mailto):/i.test(url)) {
    api.shell.openExternal.mutate({ url }).catch((error: unknown) => {
      ui.error(messageOf(error, "链接地址无效，无法打开"));
    });
    return;
  }
  const doc = resolveDocHref(props.path, target);
  if (doc) {
    void nav.openDoc(doc.path, doc.anchor || undefined);
    return;
  }
  ui.error("链接地址无效，无法打开");
}

function dataUrlBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

/**
 * E-10 插入图片：Marko 先在正文里放好占位，这里按图片策略（C-3）存好或上传，换成图片；
 * 失败时去掉占位并提示原因。
 */
async function onImage(request: ImageInsertRequest): Promise<void> {
  const placeholder = request.placeholder;
  const doc = docs.doc;
  try {
    if (!doc) {
      throw new Error("没有打开的文章");
    }
    if (request.kind && request.kind !== "image") {
      ui.error("只能插入图片");
      if (placeholder) marko.value?.replaceImagePlaceholder(placeholder, null);
      return;
    }
    const bytes = "file" in request ? new Uint8Array(await request.file.arrayBuffer()) : dataUrlBytes(request.dataUrl);
    const { src } = await api.asset.insert.mutate({ doc: doc.path, name: request.name, bytes });
    if (placeholder) {
      marko.value?.replaceImagePlaceholder(placeholder, src, request.name.replace(/\.[^.]+$/, ""));
    }
  } catch (error) {
    if (placeholder) {
      marko.value?.replaceImagePlaceholder(placeholder, null);
    }
    const code = errorCode(error);
    ui.error(code && code !== "internal" ? messageOf(error) : messageOf(error, "图片读取失败，请重试"));
  }
}

defineExpose({ recordAnchor });
</script>

<template>
  <div
    class="reader"
    :class="{ special, editing: ui.mode === 'edit' }"
  >
    <MessageBar />
    <Transition
      name="fade-content"
      mode="out-in"
    >
      <ElSkeleton
        v-if="docs.loading"
        key="loading"
        :rows="6"
        animated
      />
      <ElAlert
        v-else-if="docs.error"
        key="error"
        type="error"
        :title="docs.error"
        :closable="false"
        show-icon
      />
      <MarkoMarkdownBody
        v-else-if="docs.doc"
        ref="marko"
        :key="bodyKey"
        class="reader-body"
        :model-value="docs.draft"
        :read-only="ui.mode !== 'edit'"
        :settings="markoSettings"
        :host="markoHost"
        @update:model-value="docs.setDraft"
        @save="runCommand('doc.save')"
        @image-data="onImage"
        @outline-change="onOutline"
      />
    </Transition>

    <!-- R-8 页脚：标题和相对 docs/ 的路径 -->
    <footer
      v-if="!special && docs.doc && !docs.loading"
      class="doc-footer chrome"
    >
      <span class="footer-title">{{ title }}</span>
      <span class="footer-path">{{ footerPath }}</span>
    </footer>
  </div>
</template>

<style scoped>
.reader {
  max-width: var(--reading-width);
  margin: 0 auto;
  padding: 28px 40px 64px;
}

/*
 * Marko 正文的底色和窗口一致：它的排版区（#write）用 --md-background 画底，深色主题是一块偏蓝的底。
 * 换成窗口的底色（不用透明：Emoji 列表这类浮层也拿它当底色）；类名写两遍是为了盖过它主题里的规则
 */
.reader :deep(.marko-markdown-body.marko-markdown-body) {
  --md-background: var(--window-bg);
  background: transparent;
}

/* R-7 特殊目录页的版式：像一张落地页，窄一些、居中、上面多留白；没有大纲、进度条、页脚 */
.reader.special {
  max-width: 640px;
  padding-top: 56px;
  text-align: center;
}

.reader.special :deep(.marko-markdown-body) {
  text-align: left;
}

.doc-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  margin-top: 40px;
  padding-top: 14px;
  border-top: 1px solid var(--separator);
  color: var(--text-tertiary);
  font-size: var(--font-size-small);
}

.fade-content-enter-active,
.fade-content-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}

.fade-content-enter-from,
.fade-content-leave-to {
  opacity: 0;
  transform: translateY(2px);
}
</style>
