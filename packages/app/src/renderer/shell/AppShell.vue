<script setup lang="ts">
import type { VaultChangedEvent } from "@sololog/core/contract";
import type { Editor } from "@tiptap/core";
import { useEventListener, useMediaQuery, useWindowSize } from "@vueuse/core";
import { ElDrawer, ElSplitter, ElSplitterPanel } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { api, errorCode } from "../api/index.ts";
import OrganizeDialog from "../features/assistant/OrganizeDialog.vue";
import SelectionBubble from "../features/assistant/SelectionBubble.vue";
import ConflictDialog from "../features/editor/ConflictDialog.vue";
import JobPanel from "../features/jobs/JobPanel.vue";
import {
  ancestorTitles,
  collectAncestorKeys,
  collectDefaultOpenKeys,
  findNode,
  findSection,
  isSpecialIndex,
} from "../stores/treeUtils.ts";
import { useLibraryActions } from "./useLibraryActions.ts";
import ReaderView from "../features/reader/ReaderView.vue";
import { useReadingProgress } from "../features/reader/useReadingProgress.ts";
import SettingsDialog from "../features/settings/SettingsDialog.vue";
import { useAssistantStore } from "../stores/assistant.ts";
import { useDocStore } from "../stores/doc.ts";
import { useJobsStore } from "../stores/jobs.ts";
import { useSearchStore } from "../stores/search.ts";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";
import CommandPalette from "./CommandPalette.vue";
import { isMacPlatform, registerCommand, runCommand } from "./commands.ts";
import Inspector from "./Inspector.vue";
import { CONTENT_MIN, DOCK_MIN, dockWidths, INSPECTOR_MAX, NARROW_QUERY, SIDEBAR_MAX } from "./layout.ts";
import MessageBar from "./MessageBar.vue";
import { useNavigation } from "./navigation.ts";
import Sidebar from "./Sidebar.vue";
import Toolbar from "./Toolbar.vue";

/**
 * 外壳（U-1）：左边栏占满高度；右边是工具栏，下面是正文区和右边栏；边栏和正文之间的边能拖（ElSplitter）。
 * 窄窗口（U-5）时左右边栏改成浮在正文上的抽屉。负责文章的载入、导航、编辑相关的命令、外部改动（K-3）。
 */
const vault = useVaultStore();
const docs = useDocStore();
const ui = useUiStore();
const jobs = useJobsStore();
const search = useSearchStore();
const nav = useNavigation();
const router = useRouter();
const mac = isMacPlatform();

const reader = ref<InstanceType<typeof ReaderView> | null>(null);
const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
/** S-5 命令面板里的「新建文章」和目录后面的「＋」是同一个操作（L-7）；它用不到移动、目录属性的窗口 */
const library = useLibraryActions({ move: ref(null), sectionProps: ref(null) });
const scroller = ref<HTMLElement | null>(null);
const reloading = ref(false);
const narrow = useMediaQuery(NARROW_QUERY);
const progress = useReadingProgress(scroller);
const assistant = useAssistantStore();
/** 整理建议（A-5）的窗口 */
const organizeDoc = ref<string | null>(null);

/**
 * 正文的编辑器（Marko 2.0 的 Tiptap）：正文组件建好、重建时给出，没有时是 null。
 * serial 给划词菜单当 key：换了编辑器（换文章时 Marko 重建）就重建菜单（A-4）
 */
const liveEditor = shallowRef<{ editor: Editor; serial: number } | null>(null);
let editorSerial = 0;

function onEditor(editor: Editor | null): void {
  editorSerial += 1;
  liveEditor.value = editor ? { editor, serial: editorSerial } : null;
}

/** A-2：打开右边栏的「AI 助手」 */
function openAssistant(): void {
  ui.inspectorTab = "assistant";
  if (narrow.value) {
    ui.overlay = "inspector";
  } else {
    ui.inspectorVisible = true;
  }
}

const path = computed(() => nav.currentPath.value);
const special = computed(() => isSpecialIndex(vault.tree, path.value));
/** 首页和特殊目录页没有大纲（R-3、R-6、R-7）；「属性」一直都有，只有首页没有（E-7、E-12，通用规则 10） */
const hasOutline = computed(() => path.value !== "" && !special.value);
const hasProperties = computed(() => path.value !== "" && docs.doc !== null);
/** 右边栏一直都有：至少有「AI 助手」页签（A-2） */
const hasInspector = computed(() => true);
const title = computed(() => {
  if (docs.doc && docs.doc.path === path.value) {
    return docs.doc.title;
  }
  return path.value ? (findNode(vault.tree, path.value)?.title ?? path.value) : "首页";
});
/** 标题下面的小字（U-2）：所在的目录；首页、第一层的是知识库名称 */
const subtitle = computed(() => ancestorTitles(vault.tree, path.value).join(" / ") || vault.vaultName);

const sidebarDocked = computed(() => !narrow.value && ui.sidebarVisible);
const inspectorDocked = computed(() => !narrow.value && ui.inspectorVisible && hasInspector.value);

/**
 * 边栏的宽窄（U-1）：实际多宽由 dockWidths 按窗口算。中间那块的宽度也算好给 ElSplitter：它拖过一次以后把每一块都记成
 * 固定像素，窗口再变宽时按比例一起放大，不给的话边栏就跟着变宽了
 */
const { width: windowWidth } = useWindowSize();
const dock = computed(() =>
  dockWidths(windowWidth.value, {
    sidebar: sidebarDocked.value ? ui.sidebarWidth : null,
    inspector: inspectorDocked.value ? ui.inspectorWidth : null,
  }),
);
const mainWidth = computed(() => windowWidth.value - dock.value.sidebar);

function onSidebarResize(_index: number, sizes: number[]): void {
  ui.sidebarWidth = Math.round(sizes[0] ?? ui.sidebarWidth);
}

function onInspectorResize(_index: number, sizes: number[]): void {
  ui.inspectorWidth = Math.round(sizes[1] ?? ui.inspectorWidth);
}

const sidebarOverlay = computed({
  get: () => narrow.value && ui.overlay === "sidebar",
  set: (open) => {
    ui.overlay = open ? "sidebar" : null;
  },
});
const inspectorOverlay = computed({
  get: () => narrow.value && ui.overlay === "inspector" && hasInspector.value,
  set: (open) => {
    ui.overlay = open ? "inspector" : null;
  },
});

function toggleSidebar(): void {
  if (narrow.value) {
    sidebarOverlay.value = !sidebarOverlay.value;
  } else {
    ui.sidebarVisible = !ui.sidebarVisible;
  }
}

function toggleInspector(): void {
  if (narrow.value) {
    inspectorOverlay.value = !inspectorOverlay.value;
  } else {
    ui.inspectorVisible = !ui.inspectorVisible;
  }
}

/** 当前文章（或目录页）所在的目录：在这里新建文章（S-5、L-7）；首页、根层的文章没有（根层不能建文章） */
function currentSection() {
  const current = path.value;
  if (!current) {
    return undefined;
  }
  const dir = current.endsWith("/_index.md") ? current.slice(0, -"/_index.md".length) : current.split("/").slice(0, -1).join("/");
  return dir ? findSection(vault.tree, dir) : undefined;
}

/** S-1：打开左边栏的搜索页签（左边栏收着时先展开），焦点放进搜索框 */
function openSearch(): void {
  if (narrow.value) {
    ui.overlay = "sidebar";
  } else {
    ui.sidebarVisible = true;
  }
  search.openSearch();
}

function openDoc(target: string): void {
  if (target === path.value) {
    ui.closeOverlay();
    return;
  }
  void nav.openDoc(target);
}

watch(path, async (current) => {
  ui.clearMessage();
  ui.closeOverlay();
  vault.expand(collectAncestorKeys(vault.tree, current));
  await docs.open(current);
  // 地址里的路径只和真实的文件差大小写（Windows、macOS 上打开的是同一篇）：core 交回的是真实写法，地址换成它，
  // 标题、目录树的选中、最近打开都对得上（M5 复核）
  const opened = docs.doc?.path;
  if (opened !== undefined && opened !== current && path.value === current && opened.toLowerCase() === current.toLowerCase()) {
    await nav.replaceDoc(opened, nav.currentAnchor.value || undefined);
  }
});

watch(narrow, (isNarrow) => {
  if (!isNarrow) {
    ui.closeOverlay();
  }
});

/**
 * E-4 关窗口、退出应用（docs/architecture.md 第 9 节）：idle、saved 直接放行；还没存完的先拦下，存好再关；
 * 存不进去（failed、conflict）时拦下来问（应用内的确认），选「继续」才关。主进程不另外弹窗
 */
let closeAllowed = false;
let closing: Promise<void> | null = null;

async function closeAfterFlush(): Promise<void> {
  if (await docs.flushBeforeLeave()) {
    closeAllowed = true;
    window.close();
  }
}

useEventListener(window, "beforeunload", (event: BeforeUnloadEvent) => {
  if (closeAllowed || (closing === null && (docs.status === "idle" || docs.status === "saved"))) {
    return;
  }
  event.preventDefault();
  event.returnValue = "";
  if (closing === null) {
    closing = closeAfterFlush().finally(() => {
      closing = null;
    });
  }
});

/** K-5 重新加载：重新读设置、目录树和当前文章（受通用规则 3 约束） */
async function reloadAll(): Promise<void> {
  if (reloading.value || !(await docs.flushBeforeLeave())) {
    return;
  }
  reloading.value = true;
  ui.clearMessage();
  try {
    const settingsLoaded = await vault.loadSettings();
    if (!vault.ready) {
      return;
    }
    const treeLoaded = await vault.loadTree(true);
    // 读目录树的时候又打了字：先存好再重新载入（上面问过、决定不要的不再问）
    const typing = docs.status === "pending" || docs.status === "saving";
    const docLoaded = (!typing || (await docs.flushBeforeLeave())) && (await docs.open(path.value));
    void assistant.refreshStatus();
    void assistant.loadConversations();
    if (settingsLoaded && treeLoaded && docLoaded) {
      ui.success("已重新加载全部文章");
    } else {
      ui.error("重新加载完成，但部分内容加载失败");
    }
  } finally {
    reloading.value = false;
  }
}

/** C-1：换了内容仓库后重新载入文库并回到首页 */
async function onSettingsSaved(vaultChanged: boolean): Promise<void> {
  if (!vaultChanged) {
    // AI 工具可能换了（A-1）
    void assistant.refreshStatus();
    ui.success("设置已保存");
    return;
  }
  void assistant.switchVault();
  await vault.loadTree(true);
  vault.resetOpenKeys(collectDefaultOpenKeys(vault.tree, ""));
  if (path.value === "") {
    await docs.open("");
  } else {
    await nav.openDoc("");
  }
  ui.success("已切换内容仓库");
}

/** R-9：重启后打开上次最后看的那篇文章；它已经不存在时打开首页 */
async function lastOpenedDoc(): Promise<string> {
  try {
    const state = await api.state.get.query();
    return state.lastOpened && findNode(vault.tree, state.lastOpened) ? state.lastOpened : "";
  } catch {
    return "";
  }
}

/**
 * K-3：内容仓库在外面被改了。目录树换成新的（展开状态不变）；
 * 正在看的文章被改了：没有还没写进文件的修改就重新载入，有就打开冲突窗口（E-6）；
 * 被删了：回首页，或提示接着保存会重新创建它。应用自己的保存不会走到这里（版本号一样）。
 */
async function onVaultChanged(event: VaultChangedEvent): Promise<void> {
  vault.tree = event.tree;
  const current = docs.doc;
  if (!current || docs.loading) {
    return;
  }
  const affected = event.bulk || event.changed.includes(current.path) || event.removed.includes(current.path);
  if (!affected) {
    return;
  }
  try {
    const fresh = await api.doc.read.query({ path: current.path });
    if (docs.doc?.path !== fresh.path || fresh.version === docs.doc.version) {
      return;
    }
    // 外面的这一版已经报过冲突（窗口不选就关掉了）：不再弹，等点「有冲突」（E-6）
    if (docs.status === "conflict" && docs.conflict?.version === fresh.version) {
      return;
    }
    if (docs.dirty && fresh.body === docs.draft) {
      // 文件里就是眼前的正文：是刚写完、结果还没回来的那次保存，不是外面改的
      return;
    }
    if (docs.dirty) {
      docs.markConflict(fresh);
      ui.error("这篇文章在外部被改过");
    } else {
      docs.replaceFromDisk(fresh);
      ui.success("文章已在外部更新，已重新载入");
    }
  } catch (error) {
    if (errorCode(error) !== "not_found") {
      return;
    }
    if (docs.dirty) {
      docs.fileGone();
    } else {
      await nav.openDoc("");
      ui.success("文章已在外部被删除或移走，已回到首页");
    }
  }
}

const cleanups: Array<() => void> = [];

onMounted(async () => {
  cleanups.push(
    registerCommand({
      id: "app.reload",
      title: "重新加载",
      when: () =>
        reloading.value
          ? "正在重新加载"
          : jobs.indicator?.tone === "running"
            ? "有任务正在执行"
            : ui.settingsSaving
              ? "正在保存设置"
              : docs.loading
                ? "正在载入文章"
                : true,
      run: reloadAll,
    }),
    registerCommand({
      id: "app.settings",
      title: "设置",
      keys: ["$mod+Comma"],
      run: () => {
        ui.settingsOpen = true;
      },
    }),
    registerCommand({
      id: "doc.create",
      title: "新建文章",
      when: () => (currentSection() ? true : "先打开一个目录或其中的文章（根层不能建文章）"),
      run: () => {
        const section = currentSection();
        if (section) {
          void library.newDoc(section);
        }
      },
    }),
    // E-3、U-6：平时自动保存，Ctrl+S 立即存一次（焦点在正文里时由 Marko 的 save 事件触发）
    registerCommand({
      id: "doc.save",
      title: "立即保存",
      keys: ["$mod+KeyS"],
      when: () => (!docs.doc ? "没有打开的文章" : docs.dirty ? true : "没有要保存的修改"),
      run: () => docs.save(),
    }),
    // S-1、S-5：全文搜索、命令面板
    registerCommand({
      id: "search.focus",
      title: "全文搜索",
      keys: ["$mod+Shift+KeyF"],
      run: openSearch,
    }),
    registerCommand({
      id: "command.palette",
      title: "命令面板",
      keys: ["$mod+Shift+KeyP"],
      run: () => palette.value?.show(),
    }),
    // J-1：上传、发布各有一个入口，点开是任务面板
    registerCommand({
      id: "job.upload",
      title: "上传",
      run: () => jobs.openPanel("upload"),
    }),
    registerCommand({
      id: "job.publish",
      title: "发布",
      run: () => jobs.openPanel("publish"),
    }),
    // A-2、A-5：AI 助手、整理建议
    registerCommand({
      id: "ai.assistant",
      title: "AI 助手",
      keys: ["$mod+Shift+KeyA"],
      run: openAssistant,
    }),
    registerCommand({
      id: "ai.organize",
      title: "AI 整理建议",
      when: () => (docs.doc?.kind !== "article" ? "只有文章有整理建议" : true),
      run: () => {
        organizeDoc.value = docs.doc?.path ?? null;
      },
    }),
    registerCommand({
      id: "view.sidebar",
      title: "显示 / 隐藏左边栏",
      run: toggleSidebar,
    }),
    registerCommand({
      id: "view.inspector",
      title: "显示 / 隐藏右边栏",
      run: toggleInspector,
    }),
    registerCommand({
      id: "nav.back",
      title: "后退",
      keys: [mac ? "$mod+BracketLeft" : "Alt+ArrowLeft"],
      when: () => (nav.canGoBack.value ? true : "没有可以后退的页面"),
      run: nav.back,
    }),
    registerCommand({
      id: "nav.forward",
      title: "前进",
      keys: [mac ? "$mod+BracketRight" : "Alt+ArrowRight"],
      when: () => (nav.canGoForward.value ? true : "没有可以前进的页面"),
      run: nav.forward,
    }),
    // 通用规则 3：换文章（含回首页、后退、前进、点正文里的链接）前先存好，存不进去才问
    router.beforeEach(async (to, from) => {
      const target = typeof to.query.doc === "string" ? to.query.doc : "";
      const source = typeof from.query.doc === "string" ? from.query.doc : "";
      return target === source || (await docs.flushBeforeLeave());
    }),
  );
  const subscription = api.vault.onChanged.subscribe(undefined, {
    onData: (event) => void onVaultChanged(event as VaultChangedEvent),
  });
  // U-2：在系统菜单里点的命令（macOS 应用菜单的「设置…」）
  const menuCommands = api.app.onCommand.subscribe(undefined, { onData: (id) => void runCommand(id as string) });
  cleanups.push(() => subscription.unsubscribe(), () => menuCommands.unsubscribe(), jobs.connect(), search.connect(), assistant.connect());

  await vault.loadTree();
  const restore = path.value ? "" : await lastOpenedDoc();
  vault.resetOpenKeys(collectDefaultOpenKeys(vault.tree, restore || path.value));
  if (restore) {
    await nav.replaceDoc(restore);
  } else {
    await docs.open(path.value);
  }
});

onBeforeUnmount(() => {
  cleanups.forEach((cleanup) => cleanup());
});
</script>

<template>
  <div class="app-shell">
    <ElSplitter
      @resize="onSidebarResize"
      @resize-end="onSidebarResize"
    >
      <ElSplitterPanel
        v-if="sidebarDocked"
        :size="dock.sidebar"
        :min="DOCK_MIN"
        :max="SIDEBAR_MAX"
      >
        <aside class="sidebar-dock">
          <Sidebar
            :active-path="path"
            @open="openDoc"
          />
        </aside>
      </ElSplitterPanel>
      <ElSplitterPanel
        :size="mainWidth"
        :min="CONTENT_MIN + DOCK_MIN"
      >
        <div class="main">
          <Toolbar
            :class="{ 'traffic-light-inset': mac && !sidebarDocked }"
            :title="title"
            :subtitle="subtitle"
            :progress="special || !docs.doc ? null : progress"
            :sidebar-docked="sidebarDocked"
          />
          <ElSplitter
            class="workspace"
            @resize="onInspectorResize"
            @resize-end="onInspectorResize"
          >
            <ElSplitterPanel
              :size="mainWidth - dock.inspector"
              :min="CONTENT_MIN"
            >
              <div class="content">
                <main
                  ref="scroller"
                  class="content-scroll"
                >
                  <ReaderView
                    ref="reader"
                    :path="path"
                    :anchor="nav.currentAnchor.value"
                    :title="title"
                    :special="special"
                    :scroller="scroller"
                    @navigate="ui.closeOverlay"
                    @editor="onEditor"
                  />
                </main>
                <MessageBar />
              </div>
            </ElSplitterPanel>
            <ElSplitterPanel
              v-if="inspectorDocked"
              :size="dock.inspector"
              :min="DOCK_MIN"
              :max="INSPECTOR_MAX"
            >
              <aside class="inspector-dock">
                <Inspector
                  :outline="hasOutline"
                  :properties="hasProperties"
                  @select="reader?.recordAnchor($event)"
                />
              </aside>
            </ElSplitterPanel>
          </ElSplitter>
        </div>
      </ElSplitterPanel>
    </ElSplitter>

    <!-- U-5 窄窗口：从两侧滑出，浮在正文上；点外面或打开文章后收回 -->
    <ElDrawer
      v-model="sidebarOverlay"
      direction="ltr"
      size="280px"
      :with-header="false"
      class="sololog-overlay"
    >
      <Sidebar
        :active-path="path"
        @open="openDoc"
      />
    </ElDrawer>
    <ElDrawer
      v-model="inspectorOverlay"
      direction="rtl"
      size="280px"
      :with-header="false"
      class="sololog-overlay"
    >
      <Inspector
        :outline="hasOutline"
        :properties="hasProperties"
        @select="reader?.recordAnchor($event)"
      />
    </ElDrawer>
    <SettingsDialog @saved="onSettingsSaved" />
    <!-- A-4 选中文字后浮出的划词菜单：一直都有；换了编辑器就重建；菜单放在正文区的滚动容器里 -->
    <SelectionBubble
      v-if="liveEditor && scroller"
      :key="liveEditor.serial"
      :editor="liveEditor.editor"
      :container="scroller"
    />
    <OrganizeDialog v-model:doc-path="organizeDoc" />
    <ConflictDialog />
    <JobPanel />
    <CommandPalette ref="palette" />
  </div>
</template>

<style scoped>
.app-shell {
  height: 100vh;
  overflow: hidden;
}

.sidebar-dock {
  height: 100%;
  background: var(--sidebar-bg);
}

.main {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--window-bg);
}

.workspace {
  flex: 1;
  min-height: 0;
}

/* 消息（U-3）浮在正文上方，按它定位 */
.content {
  position: relative;
  height: 100%;
}

/* position: relative：划词菜单（A-4）放在这里面，按它定位、跟着正文滚动 */
.content-scroll {
  position: relative;
  height: 100%;
  overflow-y: auto;
  scroll-padding-top: 16px;
}

.inspector-dock {
  height: 100%;
  background: var(--panel-bg);
}

/* macOS：左边栏收起时，红绿灯按钮压在工具栏上，工具栏左边让开 */
.main .traffic-light-inset {
  padding-left: 84px;
}
</style>

<style>
/* 抽屉挂在 body 下，scoped 样式够不着。浮在正文上：四周留 8px、圆角（U-5） */
.sololog-overlay.el-drawer {
  top: 8px;
  bottom: 8px;
  height: auto;
  border-radius: var(--radius-dialog);
  overflow: hidden;
}

.sololog-overlay.el-drawer.ltr {
  left: 8px;
}

.sololog-overlay.el-drawer.rtl {
  right: 8px;
}

.sololog-overlay .el-drawer__body {
  padding: 0;
}
</style>
