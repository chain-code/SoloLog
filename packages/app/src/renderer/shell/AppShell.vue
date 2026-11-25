<script setup lang="ts">
import { ASSIST_ACTIONS, ASSIST_NAMES, type AssistAction, INSERT_ACTIONS, TYPORA_DOWNLOAD_URL, type VaultChangedEvent } from "@sololog/core/contract";
import type { Editor } from "@tiptap/core";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import { ElDrawer, ElMessageBox } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRouter } from "vue-router";
import { api, errorCode, messageOf } from "../api/index.ts";
import AssistBubble from "../features/assistant/AssistBubble.vue";
import AssistDialog from "../features/assistant/AssistDialog.vue";
import OrganizeDialog from "../features/assistant/OrganizeDialog.vue";
import type { AssistRequest } from "../features/assistant/types.ts";
import QuickCapture from "../features/capture/QuickCapture.vue";
import { readSelection, replaceSelection, selectionProblem } from "./editorSelection.ts";
import ConflictDialog from "../features/editor/ConflictDialog.vue";
import JobPanel from "../features/jobs/JobPanel.vue";
import RecentJobs from "../features/jobs/RecentJobs.vue";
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
import QuickOpen from "../features/search/QuickOpen.vue";
import SettingsDialog from "../features/settings/SettingsDialog.vue";
import { PRIVATE_BLOCKED_REASON, useAssistantStore } from "../stores/assistant.ts";
import { useDocStore } from "../stores/doc.ts";
import { useJobsStore } from "../stores/jobs.ts";
import { useSearchStore } from "../stores/search.ts";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";
import CommandPalette from "./CommandPalette.vue";
import { isMacPlatform, registerCommand } from "./commands.ts";
import Inspector from "./Inspector.vue";
import { NARROW_QUERY } from "./layout.ts";
import { useNavigation } from "./navigation.ts";
import Sidebar from "./Sidebar.vue";
import Toolbar from "./Toolbar.vue";

/**
 * 外壳（U-1）：左边栏占满高度；右边是工具栏，下面是正文区和右边栏。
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
const quickOpen = ref<InstanceType<typeof QuickOpen> | null>(null);
const palette = ref<InstanceType<typeof CommandPalette> | null>(null);
const capture = ref<InstanceType<typeof QuickCapture> | null>(null);
/** S-5 命令面板里的「新建文章」和目录后面的「＋」是同一个操作（L-7）；它用不到移动、目录属性的窗口 */
const library = useLibraryActions({ move: ref(null), sectionProps: ref(null) });
const scroller = ref<HTMLElement | null>(null);
const reloading = ref(false);
const typoraBusy = ref(false);
const narrow = useMediaQuery(NARROW_QUERY);
const progress = useReadingProgress(scroller);
const assistant = useAssistantStore();
/** 写作辅助（A-4）、整理建议（A-5）的窗口 */
const assistRequest = ref<AssistRequest | null>(null);
const organizeDoc = ref<string | null>(null);

/**
 * 正文的编辑器（Marko 2.0 的 Tiptap）：正文组件建好、重建时给出，没有时是 null。
 * serial 给浮出的 AI 写作菜单当 key：换了编辑器（换文章时 Marko 重建）就重建菜单（A-4）
 */
const liveEditor = shallowRef<{ editor: Editor; serial: number } | null>(null);
let editorSerial = 0;

function onEditor(editor: Editor | null): void {
  editorSerial += 1;
  liveEditor.value = editor ? { editor, serial: editorSerial } : null;
}

/** 编辑模式下 Marko 的编辑器；阅读模式、还没建好、已经销毁时是 null */
function editorView(): Editor | null {
  const current = liveEditor.value?.editor;
  return ui.mode === "edit" && current && !current.isDestroyed ? current : null;
}

/**
 * A-4 写作辅助的动作能不能用（浮出的菜单、命令面板都按它）：编辑模式、打开了文章；要选中文字的动作要先选中
 * （续写、总结全文不用），选区（光标）要在正文里能用的地方（editorSelection.ts 的 selectionProblem）
 */
function assistAvailability(action: AssistAction): true | string {
  if (ui.mode !== "edit") {
    return "编辑模式下才能用 AI 写作";
  }
  if (!docs.doc) {
    return "先打开一篇文章";
  }
  if (assistant.privateDocBlocked) {
    return PRIVATE_BLOCKED_REASON;
  }
  const view = editorView();
  if (!view) {
    return "编辑器还没准备好";
  }
  return selectionProblem(view.state, INSERT_ACTIONS.includes(action)) ?? true;
}

async function runAssist(action: AssistAction): Promise<void> {
  const view = editorView();
  const doc = docs.doc;
  if (!view || !doc) {
    return;
  }
  let instruction: string | undefined;
  if (action === "custom") {
    try {
      const { value } = await ElMessageBox.prompt("要怎么改？例如「改成更口语的说法」「换成表格」", "按我的要求改", {
        confirmButtonText: "开始",
        cancelButtonText: "取消",
        inputValidator: (input) => (input.trim() ? true : "写一句要求"),
      });
      instruction = value.trim();
    } catch {
      return;
    }
  }
  // 续写、总结全文：结果插在光标处，选中了文字也不换掉它（光标取选区的末尾）
  const collapse = INSERT_ACTIONS.includes(action);
  const selection = readSelection(view.state, { collapse });
  if (!selection) {
    ui.error(selectionProblem(view.state, collapse) ?? "先在正文里选中一段文字");
    return;
  }
  assistRequest.value = {
    action,
    ...(instruction ? { instruction } : {}),
    docPath: doc.path,
    selection,
    // 总结全文：编辑器里有没保存的修改时按眼前的正文总结
    ...(action === "summarizeDoc" && docs.dirty ? { docText: docs.currentBody() } : {}),
    // 写回时重新找编辑器（期间可能重建了），还得是同一篇；选区那段文字变了就不写（editorSelection.ts）
    apply: (text) => {
      const current = editorView();
      return current !== null && docs.doc?.path === doc.path && replaceSelection(current, selection, text);
    },
  };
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
/** 首页和特殊目录页没有大纲（R-3、R-6、R-7）；「属性」只在编辑模式下有，首页没有（E-7、E-12） */
const hasOutline = computed(() => path.value !== "" && !special.value);
const hasProperties = computed(() => ui.mode === "edit" && path.value !== "" && docs.doc !== null);
/** S-4：文章和目录页有「链接」页签；首页、特殊目录页没有（R-7：特殊页的版面不出右边栏） */
const hasLinks = computed(() => path.value !== "" && !special.value);
/** 右边栏一直都有：至少有「AI 助手」页签（A-2） */
const hasInspector = computed(() => true);
const title = computed(() => {
  if (docs.doc && docs.doc.path === path.value) {
    return docs.doc.title;
  }
  return path.value ? (findNode(vault.tree, path.value)?.title ?? path.value) : "首页";
});
const subtitle = computed(() => (path.value ? ancestorTitles(vault.tree, path.value).join(" / ") : vault.vaultName));

const sidebarDocked = computed(() => !narrow.value && ui.sidebarVisible);
const inspectorDocked = computed(() => !narrow.value && ui.inspectorVisible && hasInspector.value);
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

// E-4：关窗口、退出应用时有未保存的修改就拦下来，由主进程问（will-prevent-unload）
useEventListener(window, "beforeunload", (event: BeforeUnloadEvent) => {
  if (docs.dirty) {
    event.preventDefault();
    event.returnValue = "";
  }
});

/** K-5 重新加载：重新读设置、目录树和当前文章（受通用规则 3 约束） */
async function reloadAll(): Promise<void> {
  if (reloading.value || !(await docs.confirmDiscard())) {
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
    const docLoaded = await docs.open(path.value);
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
    // 向量模型可能改了：语义搜索能不能用跟着变（S-7）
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

/** E-1：切换阅读、编辑；切回阅读时关掉新建文章等结构操作的窗口、清掉提示，未保存的修改保留 */
function toggleMode(): void {
  ui.mode = ui.mode === "edit" ? "read" : "edit";
  if (ui.mode === "read") {
    ElMessageBox.close();
    ui.editDialogsEpoch += 1;
    ui.clearMessage();
  }
}

/** E-11 用 Typora 打开；找不到时说明，给「前往安装」和「稍后安装」 */
async function openInTypora(): Promise<void> {
  const current = docs.doc;
  if (!current) {
    return;
  }
  typoraBusy.value = true;
  try {
    await api.typora.open.mutate({ path: current.path });
  } catch (error) {
    if (errorCode(error) !== "typora_missing") {
      ui.error(messageOf(error, "打开 Typora 失败"));
      return;
    }
    try {
      await ElMessageBox.confirm("没有找到 Typora。装好以后就能用它打开文章，改动会自动带回应用。", "用 Typora 打开", {
        type: "info",
        confirmButtonText: "前往安装",
        cancelButtonText: "稍后安装",
      });
      await api.shell.openExternal.mutate({ url: TYPORA_DOWNLOAD_URL });
    } catch {
      // 稍后安装
    }
  } finally {
    typoraBusy.value = false;
  }
}

/**
 * K-3：内容仓库在外面被改了。目录树换成新的（展开状态不变）；
 * 正在看的文章被改了：没有未保存修改就重新载入，有就打开冲突窗口（E-6）；被删了：回首页，或提示保存会重新创建。
 * 应用自己的保存不会走到这里（版本号一样）。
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
    if (docs.dirty) {
      docs.conflict = fresh;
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
      ui.error("这篇文章的文件已经不在了，保存会重新创建它");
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
          : jobs.indicator.tone === "running"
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
      id: "mode.toggle",
      title: "切换阅读 / 编辑",
      keys: ["$mod+KeyE"],
      run: toggleMode,
    }),
    registerCommand({
      id: "doc.create",
      title: "新建文章",
      when: () =>
        ui.mode !== "edit" ? "编辑模式下才能新建文章" : currentSection() ? true : "先打开一个目录或其中的文章（根层不能建文章）",
      run: () => {
        const section = currentSection();
        if (section) {
          void library.newDoc(section);
        }
      },
    }),
    registerCommand({
      id: "doc.save",
      title: "保存",
      keys: ["$mod+KeyS"],
      when: () => (docs.saving ? "处理中" : !docs.dirty ? "暂无修改可保存" : true),
      run: () => docs.save(),
    }),
    registerCommand({
      id: "doc.reset",
      title: "重置修改",
      when: () => (docs.dirty ? true : "暂无修改可重置"),
      run: () => {
        docs.reset();
        ui.success("已重置修改");
      },
    }),
    registerCommand({
      id: "doc.typora",
      title: "用 Typora 打开",
      when: () => (typoraBusy.value ? "正在打开 Typora..." : docs.doc ? true : "没有打开的文章"),
      run: openInTypora,
    }),
    // S-1、S-2、S-5、S-6：全文搜索、快速打开、命令面板、快速记录
    registerCommand({
      id: "search.focus",
      title: "全文搜索",
      keys: ["$mod+Shift+KeyF"],
      run: openSearch,
    }),
    registerCommand({
      id: "search.quickOpen",
      title: "快速打开",
      keys: ["$mod+KeyP"],
      run: () => quickOpen.value?.show(),
    }),
    registerCommand({
      id: "command.palette",
      title: "命令面板",
      keys: ["$mod+Shift+KeyP"],
      run: () => palette.value?.show(),
    }),
    registerCommand({
      id: "capture.open",
      title: "快速记录",
      keys: ["$mod+KeyN"],
      run: () => capture.value?.show(),
    }),
    // J-1：上传、发布、备份各有一个入口，点开是任务面板；J-6 最近的任务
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
    registerCommand({
      id: "job.backup",
      title: "备份",
      run: () => jobs.openPanel("backup"),
    }),
    registerCommand({
      id: "jobs.recent",
      title: "查看最近的任务",
      run: () => {
        jobs.recentOpen = true;
      },
    }),
    // A-2、A-4、A-5、A-8：AI 助手、写作辅助（每个动作一条，选中文字后浮出的菜单和命令面板共用）、整理建议、生成向量
    registerCommand({
      id: "ai.assistant",
      title: "AI 助手",
      keys: ["$mod+Shift+KeyA"],
      run: openAssistant,
    }),
    // 没选中文字时的续写、总结全文从命令面板用：「更多」里的这一项打开它，只列出写作的几个动作（A-4、U-2）
    registerCommand({
      id: "ai.assist.menu",
      title: "AI 写作…",
      when: () => (ui.mode !== "edit" ? "编辑模式下才能用 AI 写作" : docs.doc ? true : "先打开一篇文章"),
      run: () => palette.value?.show("AI 写作："),
    }),
    ...ASSIST_ACTIONS.map((action) =>
      registerCommand({
        id: `ai.assist.${action}`,
        title: `AI 写作：${ASSIST_NAMES[action].replace(/…$/, "")}`,
        when: () => assistAvailability(action),
        run: () => void runAssist(action),
      }),
    ),
    registerCommand({
      id: "ai.organize",
      title: "AI 整理建议",
      when: () =>
        ui.mode !== "edit"
          ? "编辑模式下才能用"
          : docs.doc?.kind !== "article"
            ? "只有文章有整理建议"
            : assistant.privateDocBlocked
              ? PRIVATE_BLOCKED_REASON
              : true,
      run: () => {
        organizeDoc.value = docs.doc?.path ?? null;
      },
    }),
    registerCommand({
      id: "job.embed",
      title: "生成向量",
      run: () => jobs.openPanel("embed"),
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
    // 通用规则 3：换文章（含后退、前进、点链接）前，有未保存修改先问
    router.beforeEach(async (to, from) => {
      const target = typeof to.query.doc === "string" ? to.query.doc : "";
      const source = typeof from.query.doc === "string" ? from.query.doc : "";
      return target === source || (await docs.confirmDiscard());
    }),
  );
  const subscription = api.vault.onChanged.subscribe(undefined, {
    onData: (event) => void onVaultChanged(event as VaultChangedEvent),
  });
  cleanups.push(() => subscription.unsubscribe(), jobs.connect(), search.connect(), assistant.connect());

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
    <aside
      v-if="sidebarDocked"
      class="sidebar-dock"
    >
      <Sidebar
        :active-path="path"
        @open="openDoc"
      />
    </aside>

    <div class="main">
      <Toolbar
        :class="{ 'traffic-light-inset': mac && !sidebarDocked }"
        :title="title"
        :subtitle="subtitle"
        :progress="special || !docs.doc ? null : progress"
        :sidebar-open="sidebarDocked || sidebarOverlay"
        :inspector-open="inspectorDocked || inspectorOverlay"
        :mode="ui.mode"
        :dirty="docs.dirty"
      />
      <div class="workspace">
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
        <aside
          v-if="inspectorDocked"
          class="inspector-dock"
        >
          <Inspector
            :outline="hasOutline"
            :properties="hasProperties"
            :links="hasLinks"
            :path="path"
            @select="reader?.recordAnchor($event)"
          />
        </aside>
      </div>
    </div>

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
        :links="hasLinks"
        :path="path"
        @select="reader?.recordAnchor($event)"
      />
    </ElDrawer>
    <SettingsDialog @saved="onSettingsSaved" />
    <!-- A-4 选中文字后浮出的 AI 写作菜单：只在编辑模式下；换了编辑器就重建；菜单放在正文区的滚动容器里 -->
    <AssistBubble
      v-if="ui.mode === 'edit' && liveEditor && scroller"
      :key="liveEditor.serial"
      :editor="liveEditor.editor"
      :container="scroller"
    />
    <AssistDialog v-model:request="assistRequest" />
    <OrganizeDialog v-model:doc-path="organizeDoc" />
    <ConflictDialog />
    <JobPanel />
    <RecentJobs />
    <QuickOpen ref="quickOpen" />
    <CommandPalette ref="palette" />
    <QuickCapture ref="capture" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
}

.sidebar-dock {
  width: var(--sidebar-width);
  flex: none;
  border-right: 1px solid var(--separator);
  background: var(--sidebar-bg);
}

.main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  background: var(--window-bg);
}

.workspace {
  display: flex;
  flex: 1;
  min-height: 0;
}

/* position: relative：浮出的 AI 写作菜单（A-4）放在这里面，按它定位、跟着正文滚动 */
.content-scroll {
  position: relative;
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  scroll-padding-top: 16px;
}

.inspector-dock {
  width: var(--inspector-width);
  flex: none;
  border-left: 1px solid var(--separator);
  background: var(--inspector-bg);
}

/* macOS：左边栏收起时，红绿灯按钮压在工具栏上，工具栏左边让开 */
.main .traffic-light-inset {
  padding-left: 84px;
}
</style>

<style>
/* 抽屉挂在 body 下，scoped 样式够不着 */
.sololog-overlay .el-drawer__body {
  padding: 0;
  background: var(--sidebar-bg);
}

html.platform-darwin .sololog-overlay .el-drawer__body {
  background: var(--window-bg);
}
</style>
