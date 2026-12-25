<script setup lang="ts">
import HistoryButton from "../../components/HistoryButton.vue";
import type { Editor } from "@tiptap/core";
import { ElResult, ElSkeleton } from "element-plus";
import {
  type ImageInsertRequest,
  MarkoMarkdownBody,
  type MarkoEditorHost,
  type MarkoMarkdownBodyHandle,
  type OutlineItem,
} from "marko-editor";
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { MAX_IMAGE_BYTES } from "@sololog/core/contract";
import { api, errorCode, messageOf } from "../../api/index.ts";
import { runCommand } from "../../shell/commands.ts";
import { useNavigation } from "../../shell/navigation.ts";
import { useDocStore } from "../../stores/doc.ts";
import { useWorkspaceStore } from "../../stores/workspace.ts";
import { type UiMessage, useUiStore } from "../../stores/ui.ts";
import { toTocItems, useOutlineStore } from "../../stores/outline.ts";
import LinkCard from "./LinkCard.vue";
import { blockLinkElement, isOpenClick } from "./linkPlugin.ts";
import { useLinks } from "./linkTargets.ts";
import { installReaderPlugin, type ReaderPlugin } from "./readerPlugin.ts";
import { scrollToHeading, scrollToHeadingWhenReady } from "./scroll.ts";
import { resolveResourceUrl } from "../../shell/vaultPaths.ts";

/**
 * 正文（R-1～R-11、E-2、E-3、E-10）：一直可以改（Typora 式的所见即所得，E-2），改了自动保存（E-3）；
 * 下面是页脚。滚动的是外面的正文区。
 */
const props = defineProps<{
  path: string;
  anchor: string;
  title: string;
  special: boolean;
  scroller: HTMLElement | null;
  pending?: boolean;
}>();
/** editor：正文的编辑器建好、重建、拿掉时给出（划词菜单用，A-4） */
const emit = defineEmits<{ navigate: []; editor: [instance: Editor | null] }>();

const nav = useNavigation();
const docs = useDocStore();
const workspace = useWorkspaceStore();
const body = computed({
  get: () => props.pending ? workspace.form?.body ?? "" : docs.draft,
  set: (value: string) => {
    if (!props.pending) docs.setDraft(value);
    else if (workspace.form?.type === "article") workspace.form.body = value;
  },
});
const ui = useUiStore();
const outline = useOutlineStore();
/** Marko 2.0 的组件另外给出编辑器实例（Tiptap；类型声明里是 unknown，docs/architecture.md 11.4 节） */
const marko = ref<(MarkoMarkdownBodyHandle & { editor(): unknown }) | null>(null);

const footerPath = computed(() => props.path || "_index.md");
/** 只按文章换编辑器：保存、外部重新载入时不重建，免得丢掉光标 */
const bodyKey = computed(() => props.pending ? workspace.form?.id : docs.doc?.path ?? "");
/** 正文用 Marko 自带的浅色主题，不覆盖它的样式（R-1、U-1） */
const markoSettings = {
  theme: "solo" as const,
  // Marko 2.0 的源码模式（Ctrl+/）、专注模式（F8）、打字机模式（F9）应用里不用：源码模式下正文视图藏起来，
  // 点大纲、搜索结果滚到小节都不起作用；关掉这几个键（null 是 Marko 不处理），模式本身按默认的关着
  keyBindings: { toggleSourceMode: null, toggleFocusMode: null, toggleTypewriterMode: null },
};

/**
 * 交给 Marko 的外部能力（Marko 2.0 的 host）：
 * - 正文里的相对资源地址按文章所在的目录解析成站内路径（协议只放行图片）；链接的地址原样（打开时由 openLink 解析）。
 * - 打开链接（Ctrl+Shift+O）：原样的地址交给 openLink。不给的话 Marko 按 1.x 的规则发 openLink、openAnchor
 *   事件，本地 Markdown 链接的锚点会被去掉（R-9 带锚点打开就做不到）。单击链接在 linkPlugin 里先拦下。
 * - 插入图片失败的提示用应用的消息。
 */
const markoHost = computed<Partial<MarkoEditorHost>>(() => {
  const docPath = docs.doc?.path ?? props.path;
  return {
    resolveUrl: (url, kind) => {
      if (kind === "link") return url;
      if (!props.pending) return resolveResourceUrl(docPath, url);
      if (/^https?:\/\//i.test(url)) return url;
      return /^assets\/[^/\\]+$/.test(url)
        ? `/draft/${workspace.list.binding}/${bodyKey.value}/${url}` : "";
    },
    openLink,
    reportError: (message) => ui.error(message),
  };
});

/** Marko 的编辑器实例（还没建好、已经销毁时是 null） */
function editor(): Editor | null {
  const instance = marko.value?.editor() as Editor | null | undefined;
  return instance && !instance.isDestroyed ? instance : null;
}

/** 现在的编辑器（链接的小窗用）；没有时是 null */
const liveEditor = shallowRef<Editor | null>(null);
const root = ref<HTMLElement | null>(null);

/** 标题的 id、链接的单击、分列（readerPlugin.ts）：每次建好编辑器装上，标题按大纲给的 id 标；再把编辑器交给外壳 */
let plugin: ReaderPlugin | null = null;
let outlineIds: string[] = [];

watch(marko, () => {
  plugin?.dispose();
  plugin = null;
  const instance = editor();
  if (instance) {
    plugin = installReaderPlugin(instance, { openLink });
    plugin.setHeadingIds(outlineIds);
  }
  liveEditor.value = instance;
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
  if (!props.pending) void nav.setAnchor(id);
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

const describeLink = useLinks(() => props.path);

/**
 * R-5 打开正文里的链接（原样的地址）：本文锚点滚过去；仓库里的另一篇文章在应用里打开（带锚点的定位到那个标题，R-9）；
 * 外部网址用系统浏览器打开，只允许 http、https、mailto。打不开的提示原因
 */
function openLink(href: string): void {
  const { target, problem } = describeLink(href);
  if (problem !== null) {
    ui.error(problem);
  } else if (target.kind === "heading") {
    goToHeading(target.id);
  } else if (target.kind === "doc") {
    void nav.openDoc(target.path, target.anchor || undefined);
  } else if (target.kind !== "invalid") {
    api.shell.openExternal.mutate({ url: target.url }).catch((error: unknown) => {
      ui.error(messageOf(error, "链接地址无效，无法打开"));
    });
  }
}

/**
 * HTML 块里的链接、图片上的链接：Marko 在按下鼠标时就进入源码、不交给编辑器的 handleClick，在捕获阶段先拦下（R-5）。
 * 按住 Alt 的不拦，照 Marko 的做法进入源码
 */
function blockLinkOf(event: MouseEvent): HTMLAnchorElement | null {
  return isOpenClick(event) ? blockLinkElement(event.target) : null;
}

function onMousedownCapture(event: MouseEvent): void {
  if (blockLinkOf(event)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

function onClickCapture(event: MouseEvent): void {
  const link = blockLinkOf(event);
  if (link) {
    event.preventDefault();
    event.stopPropagation();
    openLink(link.getAttribute("href") ?? "");
  }
}

/** 请求里的图片：一般是 File；data: 地址的按地址里写的类型还原成 File */
function imageFile(request: ImageInsertRequest): File {
  if ("file" in request) {
    return request.file;
  }
  const bytes = Uint8Array.from(atob(request.dataUrl.slice(request.dataUrl.indexOf(",") + 1)), (char) => char.charCodeAt(0));
  return new File([bytes], request.name, { type: /^data:([^;,]+)/.exec(request.dataUrl)?.[1] ?? "" });
}

/** 没传上去、等着「重试」的图片，和说明它们的那条消息（消息收掉了就不再算） */
let failedImages: File[] = [];
let failedMessage: UiMessage | null = null;

/** 没传上去：说明原因，带「重试」；一次贴的几张都没传上去时一起重试 */
function uploadFailed(file: File, reason: string): void {
  failedImages = ui.message !== null && ui.message === failedMessage ? [...failedImages, file] : [file];
  const count = failedImages.length;
  ui.error(count > 1 ? `${count} 张图片没传上去：${reason}` : reason, { label: "重试", run: pasteAgain });
  failedMessage = ui.message;
}

/** 「重试」：把没传上去的再贴进正文（光标所在处），Marko 照样先放占位、再发 imageData */
function pasteAgain(): void {
  const view = editor()?.view;
  const files = failedImages;
  if (!view) {
    return;
  }
  ui.clearMessage();
  for (const file of files) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }
}

/**
 * E-10 插入图片：Marko 先在正文里放好占位（imageData 事件），这里传到图床，拿到网址后换成图片（replaceImagePlaceholder）。
 * 失败时去掉占位、提示原因，带「重试」（同样的图再传一次）；还没配图床时 core 不传，提示「还没配图床」，带「打开设置」。
 * 私有文章也一样传；图片不存进内容仓库
 */
async function onImage(request: ImageInsertRequest): Promise<void> {
  const replace = (url: string | null) => {
    if (request.placeholder) {
      marko.value?.replaceImagePlaceholder(request.placeholder, url);
    }
  };
  if (request.kind && request.kind !== "image") {
    replace(null);
    ui.error("只能插入图片");
    return;
  }
  const docPath = docs.doc?.path;
  const file = imageFile(request);
  if (file.size > MAX_IMAGE_BYTES) {
    // 太大的不用整张交给主进程再拒绝
    replace(null);
    ui.error("图片不能超过 20MB");
    return;
  }
  if (props.pending) {
    const name = file.name.replace(/[^\w.\u4e00-\u9fa5-]/g, "_");
    const path = `assets/${crypto.randomUUID()}-${name}`;
    replace(await workspace.upload(file, path, "文章图片") ? path : null);
    return;
  }
  try {
    const { url } = await api.image.upload.mutate({ bytes: new Uint8Array(await file.arrayBuffer()), type: file.type });
    replace(url);
  } catch (error) {
    replace(null);
    const code = errorCode(error);
    if (code === "not_configured") {
      ui.error(messageOf(error), { label: "打开设置", run: () => ui.openSettings("image") });
    } else if (code === "bad_request" || docs.doc?.path !== docPath) {
      // 类型不对，重传也一样；换了文章就不往别的文章里贴
      ui.error(messageOf(error, "图片没传上去"));
    } else {
      uploadFailed(file, messageOf(error, "图片没传上去"));
    }
  }
}

defineExpose({ recordAnchor, root });
</script>

<template>
  <div
    ref="root"
    class="reader"
    :class="{ special }"
    @mousedown.capture="onMousedownCapture"
    @click.capture="onClickCapture"
  >
    <div
      v-if="!pending && !special && docs.doc && !docs.loading"
      class="article-history chrome"
    >
      <HistoryButton />
    </div>
    <Transition
      name="fade-content"
      mode="out-in"
    >
      <ElSkeleton
        v-if="!pending && docs.loading"
        key="loading"
        class="reader-loading"
        :rows="6"
        animated
      />
      <ElResult
        v-else-if="!pending && docs.error"
        key="error"
        class="reader-error"
        icon="error"
        title="读不到这篇文章"
        :sub-title="docs.error"
      />
      <MarkoMarkdownBody
        v-else-if="pending || docs.doc"
        ref="marko"
        :key="bodyKey"
        v-model="body"
        class="reader-body"
        :read-only="false"
        :settings="markoSettings"
        :host="markoHost"
        @save="runCommand('doc.save')"
        @image-data="onImage"
        @outline-change="onOutline"
      />
    </Transition>

    <!-- R-8 页脚：标题和相对 docs/ 的路径 -->
    <footer
      v-if="!pending && !special && docs.doc && !docs.loading"
      class="doc-footer chrome"
    >
      <span class="footer-title">{{ title }}</span>
      <span class="footer-path">{{ footerPath }}</span>
    </footer>

    <!-- R-5：鼠标停在链接上的小窗 -->
    <LinkCard
      :container="root"
      :scroller="scroller"
      :editor="liveEditor"
      :describe="describeLink"
      @open="openLink"
    />
  </div>
</template>

<style scoped>
.article-history { display:flex; justify-content:flex-end; margin:8px 0 0; }
.reader {
  max-width: var(--reading-width);
  margin: 0 auto;
  padding: 4px 18px 32px;
}

.reader-loading {
  padding: 36px 30px;
}

.reader-error {
  --el-result-padding: 100px 30px;
  --el-result-icon-font-size: 36px;
  --el-result-title-font-size: var(--font-size-title);
  --el-result-title-margin-top: 10px;
  --el-result-subtitle-margin-top: 6px;
  user-select: text;
}

/* R-5：链接上是手指；正在改的（正文有焦点、源码显示着：后面的标记没藏起来）单击只放光标，是文字光标 */
.reader :deep(.ProseMirror a[href]) {
  cursor: pointer;
}

.reader :deep(.ProseMirror-focused a.md-link:has(+ .md-mark:not(.md-hidden))) {
  cursor: text;
}

/* E-10：Marko 的图片占位只写文件名，后面补上在做什么 */
.reader :deep(.md-image-placeholder)::after {
  content: " 正在上传到图床…";
}

/* R-7 特殊目录页的版式：没有大纲、进度条、页脚；有分列（R-11）时放宽 */
.reader.special {
  max-width: 680px;
}

.reader.special:has(.book-columns) {
  max-width: var(--columns-width);
}

.reader.special:has(.book-columns) :deep(#write) {
  max-width: none;
}

/* R-11 分列：样子照博客的 book-columns */
.reader :deep(.book-columns) {
  display: flex;
  flex-wrap: wrap;
  gap: 0 24px;
  padding: 0;
  list-style: none;
}

.reader :deep(.book-columns > li) {
  flex: 1 1 0;
  min-width: var(--column-min-width);
  margin: 0;
  list-style: none;
  overflow-wrap: anywhere;
}

.reader :deep(.book-columns :is(h1, h2, h3, h4, h5, h6)) {
  margin: 12px 0;
  border: 0;
  font-size: var(--column-heading-size);
  font-weight: normal;
  line-height: 1.3;
}

.reader :deep(.book-columns ul),
.reader :deep(.book-columns ol) {
  margin: 0 0 12px;
  padding-left: 24px;
}

.reader :deep(.book-columns li p) {
  margin: 0;
}

.reader :deep(.book-columns a) {
  text-decoration: none;
}

.reader :deep(.book-columns a:hover) {
  text-decoration: underline;
}

/* 短代码的那一行：高度不变，平时看不见；光标在里面、鼠标移上去时显示 */
.reader :deep(.book-shortcode) {
  margin: 0;
  color: transparent;
  font-family: var(--font-mono);
  font-size: var(--font-size-small);
  line-height: 18px;
}

.reader :deep(.book-shortcode.active),
.reader :deep(.book-shortcode:hover) {
  color: var(--text-secondary);
}

/* 显示原来的直引号，不要 Marko 换的弯引号（它藏直引号的规则带 #write，这里也带上才盖得过） */
.reader :deep(#write .book-shortcode .md-smart-punct) {
  display: none;
}

.reader :deep(#write .book-shortcode .md-hidden) {
  display: inline;
}

.reader :deep(.book-attr) {
  display: none;
}

.doc-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  margin: 0 30px;
  padding-top: 12px;
  border-top: 1px solid var(--separator);
  color: var(--text-secondary);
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
