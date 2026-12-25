<script setup lang="ts">
import { ABOUT_PATH, type DraftInput, type VaultChangedEvent } from "@sololog/core/contract";
import { CodeXml, FileText, PenLine } from "lucide-vue-next";
import type { Editor } from "@tiptap/core";
import { useElementSize, useEventListener, useLocalStorage, useMediaQuery } from "@vueuse/core";
import { ElButton, ElDialog, ElDrawer, ElEmpty, ElInput, ElSplitter, ElSplitterPanel } from "element-plus";
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { api, errorCode, messageOf } from "../api/index.ts";
import MemoryUpload from "../features/memory/MemoryUpload.vue";
import MemoryPane from "../features/memory/MemoryPane.vue";
import MemoryPage from "../features/memory/MemoryPage.vue";
import { useAbilityStore } from "../stores/ability.ts";
import AbilitiesPage from "../features/abilities/AbilitiesPage.vue";
import { useMemoryStore } from "../stores/memory.ts";
import { newDraft, useWorkspaceStore } from "../stores/workspace.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { useProjectsStore } from "../stores/projects.ts";
import ProjectPage from "../features/projects/ProjectPage.vue";
import InstallDialog from "../features/projects/InstallDialog.vue";
import { markdownHtml } from "../features/assistant/answerHtml.ts";
import LibraryRefresh from "./LibraryRefresh.vue";
import { folderRequest } from "./folderActions.ts";
import ResourceActions from "./ResourceActions.vue";
import { dragResource, endResourceDrag, resourceMenu } from "./resourceActions.ts";
import { resourceType } from "../stores/resourceUtils.ts";
import { confirmDanger } from "../components/confirm.ts";
import ResourceView from "../features/resources/ResourceView.vue";
import ResourceEdit from "../features/resources/ResourceEdit.vue";
import BookmarkDialog from "../features/resources/BookmarkDialog.vue";
import BookmarkCards from "../features/resources/BookmarkCards.vue";
import HistoryDialog from "../features/history/HistoryDialog.vue";
import DraftEditor from "../features/inbox/DraftEditor.vue";
import InboxList from "../features/inbox/InboxList.vue";
import SkillView from "../features/skills/SkillView.vue";
import OrganizeDialog from "../features/assistant/OrganizeDialog.vue";
import SelectionBubble from "../features/assistant/SelectionBubble.vue";
import ConflictDialog from "../features/editor/ConflictDialog.vue";
import HomePage from "../features/home/HomePage.vue";
import JobPanel from "../features/jobs/JobPanel.vue";
import {
  ancestorTitles,
  collectAncestorKeys,
  collectDefaultOpenKeys,
  findNode,
  findSection,
  firstResource,
  isSpecialIndex,
  resourceBranch,
  skillTree,
  type SkillNode,
} from "../stores/treeUtils.ts";
import { useArticleActions } from "./useLibraryActions.ts";
import { findColumns } from "../features/reader/columnsPlugin.ts";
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
import { type Availability, isMacPlatform, registerCommand, runCommand } from "./commands.ts";
import AssistantPanel from "../features/assistant/AssistantPanel.vue";
import { useLibraryPages } from "./useLibraryPages.ts";
import Inspector from "./Inspector.vue";
import { CONTENT_MIN, DOCK_MIN, dockWidths, INSPECTOR_MAX, NARROW_QUERY, SIDEBAR_MAX } from "./layout.ts";
import MessageBar from "./MessageBar.vue";
import { useNavigation } from "./navigation.ts";
import Sidebar from "./Sidebar.vue";
import Toolbar from "./Toolbar.vue";
import WorkspaceNav from "./WorkspaceNav.vue";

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
const { newDoc } = useArticleActions();
const scroller = ref<HTMLElement | null>(null);
const reloading = ref(false);
const narrow = useMediaQuery(NARROW_QUERY);
const navigationVisible = useLocalStorage("sololog.navigationVisible", true);
const activeLibrary = nav.library;
const inInbox = nav.inInbox;
const { inProjects, projectId, inAbout, inMemory, inAbilities } = nav;
const memory=useMemoryStore();
const { recent, preferred, destination, hasAbout, startAbout } = useLibraryPages();
const sourceMode = ref(false);
const projects = useProjectsStore();
const route = useRoute();
const workspace = useWorkspaceStore();
const catalog = useResourcesStore();
const ability = useAbilityStore();
const editing = ref<InstanceType<typeof ResourceEdit>>();
const historyDialog = ref<InstanceType<typeof HistoryDialog>>();
const bookmarks = ref<InstanceType<typeof BookmarkDialog>>();
const currentType = computed(() => activeLibrary.value ? resourceType(activeLibrary.value.key) : null);
const cardLibrary = computed(() => currentType.value==="bookmark" || currentType.value==="tool");
const selectedId = computed(() => currentType.value && route.query[currentType.value]);
const folder = computed(() => typeof route.query.folder === "string" ? route.query.folder : "");
const branch = computed(() => resourceBranch(skillTree(
  catalog.items.filter(row => row.type === currentType.value),
  catalog.folders.filter(row => row.type === currentType.value),
), folder.value));
function branchAction(event:MouseEvent,row:SkillNode) {
  if (row.children && event.type==="contextmenu") folderRequest.value=row;
  const item = catalog.items.find(x => x.type===currentType.value && x.id===row.id);
  if (!item) return;
  if (event instanceof DragEvent) dragResource(event,item);
  else resourceMenu(event,item);
}
function openBranch(row:SkillNode): void {
  if (row.children) void router.push({name:route.name,query:{folder:row.id.slice(1)}});
  else if (currentType.value) void nav.openResource({type:currentType.value,id:row.id});
}
const extraction = computed({ get:() => assistant.extraction, set:value => { assistant.extraction = value; } });
let creating: DraftInput | null = null;
const inDocs = computed(() => activeLibrary.value?.key === "docs");
const progress = useReadingProgress(scroller, computed(() => reader.value?.root ?? null));
const assistant = useAssistantStore();
/** 整理建议（A-5）的窗口 */
const organizeDoc = ref<string | null>(null);

/**
 * 正文的编辑器（Marko 2.0 的 Tiptap）：正文组件建好、重建时给出，没有时是 null。
 * serial 给划词菜单当 key：换了编辑器（换文章时 Marko 重建）就重建菜单（A-4）
 */
const liveEditor = shallowRef<{ editor: Editor; serial: number } | null>(null);
let editorSerial = 0;
// WS-07：每条历史单独记阅读位置，同一篇文章从不同入口打开时互不覆盖。
const positions = new Map<number, { path: string; top: number }>();
let position: number = window.history.state.position;
let restoreTop = 0;
let leavingTop = 0;

function onEditor(editor: Editor | null): void {
  editorSerial += 1;
  liveEditor.value = editor ? { editor, serial: editorSerial } : null;
  if (editor && restoreTop) {
    scroller.value?.scrollTo({ top: restoreTop });
    restoreTop = 0;
  }
}

/** A-2：所有资料库共用独立的右侧助手，不更改文库大纲与属性状态。 */
function openAssistant(): void {
  ui.overlay = "assistant";
}

const path = computed(() => inAbout.value ? ABOUT_PATH : inDocs.value ? nav.currentPath.value : "");
const special = computed(() => isSpecialIndex(vault.tree, path.value));
// R-7、R-11：特殊目录页的分列沿用原阅读宽度，临时把主导航放进抽屉，不改用户的折叠设置。
const floatingNavigation = computed(() => narrow.value || (special.value && !!liveEditor.value && findColumns(liveEditor.value.editor.state.doc).length > 0));
const navigationDocked = computed(() => !floatingNavigation.value && navigationVisible.value);
/** R-3、R-7 特殊目录页没有大纲，空文库没有文章属性。 */
const hasOutline = computed(() => path.value !== "" && !special.value);
const hasProperties = computed(() => path.value !== "" && docs.doc !== null);
const title = computed(() => {
  if (inAbout.value) return "关于本站";
  if (inInbox.value) return "收集箱";
  if (inMemory.value) return "个人记忆";
  if (inAbilities.value) return ability.filename || "能力库";
  if (inProjects.value) return projects.items.find(item => item.id === projectId.value)?.name ?? "本机项目";
  if (!inDocs.value) {
    return catalog.detail?.title ?? (folder.value.split("/").at(-1) || activeLibrary.value?.title || "首页");
  }
  if (docs.doc && docs.doc.path === path.value) {
    return docs.doc.title;
  }
  return path.value ? (findNode(vault.tree, path.value)?.title ?? path.value) : "知识库";
});
/** U-2 标题下显示当前目录或资料位置。 */
const subtitle = computed(() => {
  if (inAbilities.value) return [ability.location,ability.status].filter(Boolean).join(" · ");
  if (inAbout.value) return "";
  if (inDocs.value) return ancestorTitles(vault.tree, path.value).join(" / ") || vault.vaultName;
  if (!catalog.detail && !folder.value) return "";
  return [activeLibrary.value?.title,catalog.detail?.folder ?? folder.value].filter(Boolean).join(" / ");
});

const hasSidebar = computed(() => !!activeLibrary.value || inInbox.value || ability.active);
const sidebarDocked = computed(() => hasSidebar.value && !narrow.value && ui.sidebarVisible);
const main = ref<HTMLElement | null>(null);
const { width: available } = useElementSize(main);
// 一级栏以外放不下两栏和正文时，先把右栏改成抽屉。首页和空库按需打开助手。
const floatingInspector = computed(() => !inDocs.value || !path.value || narrow.value || available.value < CONTENT_MIN + DOCK_MIN * 2);
const inspectorDocked = computed(() => !floatingInspector.value && ui.inspectorVisible);

/**
 * 边栏的宽窄（U-1）：实际多宽由 dockWidths 按窗口算。中间那块的宽度也算好给 ElSplitter：它拖过一次以后把每一块都记成
 * 固定像素，窗口再变宽时按比例一起放大，不给的话边栏就跟着变宽了
 */
const dock = computed(() =>
  dockWidths(available.value, {
    sidebar: sidebarDocked.value ? ui.sidebarWidth : null,
    inspector: inspectorDocked.value ? ui.inspectorWidth : null,
  }),
);
const mainWidth = computed(() => available.value - dock.value.sidebar);

function onSidebarResize(_index: number, sizes: number[]): void {
  ui.sidebarWidth = Math.round(sizes[0] ?? ui.sidebarWidth);
}

function onInspectorResize(_index: number, sizes: number[]): void {
  ui.inspectorWidth = Math.round(sizes[1] ?? ui.inspectorWidth);
}

const sidebarOverlay = computed(() => narrow.value && ui.overlay === "sidebar");
const inspectorOverlay = computed(() => floatingInspector.value && ui.overlay === "inspector");

function toggleNavigation(): void {
  if (floatingNavigation.value) {
    ui.overlay = ui.overlay === "navigation" ? null : "navigation";
  } else {
    navigationVisible.value = !navigationVisible.value;
  }
}

function toggleSidebar(): void {
  if (narrow.value) {
    ui.overlay = sidebarOverlay.value ? null : "sidebar";
  } else {
    ui.sidebarVisible = !ui.sidebarVisible;
  }
}

function toggleInspector(): void {
  if (floatingInspector.value) {
    ui.overlay = inspectorOverlay.value ? null : "inspector";
  } else {
    ui.inspectorVisible = !ui.inspectorVisible;
  }
}

/** S-5、L-7 只能在具体目录下新建文章。 */
function currentSection() {
  const current = path.value;
  if (!current || !inDocs.value) {
    return undefined;
  }
  const dir = current.endsWith("/_index.md") ? current.slice(0, -"/_index.md".length) : current.split("/").slice(0, -1).join("/");
  return dir ? findSection(vault.tree, dir) : undefined;
}

/** S-1：打开左边栏的搜索页签（左边栏收着时先展开），焦点放进搜索框 */
async function openSearch(): Promise<void> {
  if (!inDocs.value && await nav.openDoc("")) {
    return;
  }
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

async function loadSelection(): Promise<void> {
  catalog.close();
  if (inInbox.value) {
    const id = typeof route.query.draft === "string" ? route.query.draft : workspace.list.drafts[0]?.id;
    if (creating && creating.id === id) {
      workspace.start(creating);
      creating = null;
    } else {
      await workspace.open(id);
    }
  } else {
    workspace.reset();
    workspace.clearFilter();
    const type = currentType.value;
    if (!type || type === "article" || folder.value) return;
    const id = typeof selectedId.value === "string" ? selectedId.value
      : type === "bookmark" || type === "tool" ? undefined : firstResource(catalog.items.filter(row => row.type === type))?.id;
    if (id) await catalog.open({ type, id });
  }
}

async function leaveEdit(): Promise<boolean> {
  if (ability.active) return ability.flush();
  if (!catalog.editing) return true;
  if (catalog.detail?.type === "bookmark" || catalog.detail?.type === "tool") return await editing.value?.save() ?? false;
  if (catalog.busy) return false;
  return confirmDanger("离开后将丢弃尚未保存的修改。", "结束编辑？", "放弃修改");
}

async function createDraft(input: DraftInput, fixed=false): Promise<void> {
  if (workspace.busy || creating) return;
  const origin = route.fullPath;
  if (!await workspace.enable()) {
    if (workspace.list.problem) ui.error(workspace.list.problem);
    return;
  }
  // 旧收藏首次导入需要写入各分类。等待期间用户可能已经切到另一库。
  if (route.fullPath !== origin) {
    await catalog.refresh(workspace.list.binding);
    return;
  }
  if (input.type === "tool" && currentType.value === "tool") {
    bookmarks.value?.showTool(input,fixed);
    return;
  }
  creating = input;
  if (await nav.openDraft(input.id)) creating = null;
  extraction.value = null;
}

function createInFolder(folder: string,fixed:boolean): void {
  const type = currentType.value;
  if (type === "bookmark") bookmarks.value?.show(false, folder,fixed);
  else if (type && type !== "article") void createDraft({ ...newDraft(type), folder },fixed);
}

async function extractSkill(): Promise<void> {
  const current = docs.doc?.path;
  await docs.save();
  await workspace.refresh();
  if (!docs.doc || docs.doc.path !== current || docs.dirty) return;
  try {
    extraction.value = await api.workspace.extract.query({
      binding: workspace.list.binding, path: docs.doc.path, version: docs.doc.version,
    });
  } catch (error) {
    ui.error(messageOf(error));
  }
}

watch([() => route.name, () => route.query.file, () => route.query.draft, selectedId, folder], async ([name], [previousName]) => {
  ui.closeOverlay();
  const url = route.fullPath;
  const resource = currentType.value && !inDocs.value;
  const top = catalog.visit(window.history.state.position, resource ? url : "", leavingTop);
  // 只处理同库换项。跨库时由下面的文库监听先记住阅读位置，再回到页首。
  if (name === previousName && !inDocs.value) scroller.value?.scrollTo({ top: 0 });
  await loadSelection();
  await nextTick();
  if (resource && route.fullPath === url) scroller.value?.scrollTo({top});
});

watch([path, activeLibrary, inInbox, () => inAbout.value && hasAbout.value], async ([current], [previous, previousLibrary]) => {
  ui.clearMessage();
  sourceMode.value = false;
  if (ui.overlay !== "assistant" || !inDocs.value) ui.closeOverlay();
  if (previousLibrary?.key === "docs") {
    positions.set(position, { path: previous, top: leavingTop });
  }
  position = window.history.state.position;
  // 后退后改走另一篇会复用历史序号，不能套用被替换的文章的阅读位置。
  const saved = positions.get(position);
  restoreTop = saved?.path === current ? saved.top : 0;
  if (!current || (inAbout.value && !hasAbout.value)) {
    liveEditor.value = null;
    docs.close();
    scroller.value?.scrollTo({ top: 0 });
    return;
  }
  if (inDocs.value) vault.expand(collectAncestorKeys(vault.tree, current));
  await docs.open(current);
  // 地址里的路径只和真实的文件差大小写（Windows、macOS 上打开的是同一篇）：core 交回的是真实写法，地址换成它，
  // 标题、目录树的选中、最近打开都对得上
  const opened = docs.doc?.path;
  if (opened !== undefined && opened !== current && path.value === current && opened.toLowerCase() === current.toLowerCase()) {
    await nav.replaceDoc(opened, nav.currentAnchor.value || undefined);
  }
});

watch([narrow, floatingInspector], ui.closeOverlay);

/**
 * E-4 关窗口、退出应用（docs/architecture.md 第 9 节）：idle、saved 直接放行；还没存完的先拦下，存好再关；
 * 存不进去（failed、conflict）时拦下来问（应用内的确认），选「继续」才关。主进程不另外弹窗
 */
let closeAllowed = false;
let closing: Promise<void> | null = null;

async function closeAfterFlush(): Promise<void> {
  if (await memory.leaveModel() && await memory.flush() && await leaveEdit() && await workspace.flushBeforeLeave() && await docs.flushBeforeLeave()) {
    if (ability.hasDrafts() && !await confirmDanger("有 JSON 草稿格式有误，关闭后将丢失这些修改。","关闭窗口？","放弃草稿并关闭")) return;
    closeAllowed = true;
    window.close();
  }
}

useEventListener(window, "beforeunload", (event: BeforeUnloadEvent) => {
  if (closeAllowed || (closing === null && !memory.modelOpen && !memory.dirty && !ability.dirty && !ability.hasDrafts() && !catalog.editing && !workspace.busy && !workspace.saving && !workspace.dirty && (docs.status === "idle" || docs.status === "saved"))) {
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

function canReload(): Availability {
  if (catalog.editing) return "请先保存或取消编辑";
  if (reloading.value) return "正在重新加载";
  if (jobs.indicator?.tone === "running") return "有任务正在执行";
  if (ui.settingsSaving) return "正在保存设置";
  return docs.loading ? "正在载入文章" : true;
}

/** K-5 重读设置和文库。WS-06 只重读资料仓库本地文件，刷新索引。 */
async function reload(all: boolean): Promise<void> {
  reloading.value = true;
  try {
    if (!await workspace.flushBeforeLeave() || !(await docs.flushBeforeLeave())) return;
    ui.clearMessage();
    const settingsLoaded = all || await vault.loadSettings();
    if (!vault.ready) {
      return;
    }
    const treeLoaded = await vault.loadTree(all ? "all" : true);
    if (all) {
      await workspace.refresh();
      await catalog.refresh(workspace.list.binding);
      if (!await workspace.flush()) return;
      if (workspace.list.problem || catalog.problem) {
        ui.error(workspace.list.problem || catalog.problem);
        return;
      }
      if (!workspace.form || workspace.version) await loadSelection();
    }
    // 读目录树的时候又打了字：先存好再重新载入（上面问过、决定不要的不再问）
    const typing = docs.status === "pending" || docs.status === "saving";
    if (typing && !(await docs.flushBeforeLeave())) return;
    const docLoaded = !path.value || (inAbout.value && !hasAbout.value) || await docs.open(path.value);
    if (settingsLoaded && treeLoaded && docLoaded) {
      ui.success(all ? "已重新读取本地资料" : "已重新加载全部文章");
    } else {
      ui.error(all ? vault.treeError || docs.error || "重新读取全库失败" : "重新加载完成，但部分内容加载失败");
    }
  } finally {
    reloading.value = false;
  }
}

/** C-1 换库后恢复有效文章，空库保留空态。 */
async function onSettingsSaved(vaultChanged: boolean): Promise<void> {
  if (!vaultChanged) {
    // AI 工具可能换了（A-1）
    void assistant.refreshStatus();
    ui.success("设置已保存");
    return;
  }
  void assistant.switchVault();
  projects.reset();
  positions.clear();
  workspace.reset();
  await catalog.refresh("");
  await workspace.refresh();
  await catalog.refresh(workspace.list.binding);
  await vault.loadTree(true);
  vault.resetOpenKeys(collectDefaultOpenKeys(vault.tree, ""));
  recent.value = "";
  if (inDocs.value && path.value === preferred() && path.value) await docs.open(path.value);
  else await nav.openDoc(preferred());
  ui.success("已切换内容仓库");
}

/** R-9：上次阅读目标失效时回到第一篇文章。 */
async function lastOpenedDoc(treeReady: Promise<boolean>): Promise<string> {
  const state = await api.state.get.query().catch(() => null);
  await treeReady;
  recent.value = state?.lastOpened ?? "";
  return preferred();
}

/**
 * K-3：内容仓库在外面被改了。目录树换成新的（展开状态不变）；
 * 正在看的文章被改了：没有还没写进文件的修改就重新载入，有就打开冲突窗口（E-6）；
 * 文章被删时保留未保存的正文，继续保存会重建原文件。
 */
async function onVaultChanged(event: VaultChangedEvent): Promise<void> {
  const articles = event.bulk || event.changed.length > 0 || event.removed.length > 0;
  const applied = event.receipts?.every(row => {
    if (row.type === "draft") {
      return row.binding === workspace.list.binding && workspace.list.drafts.some(d => d.id === row.id && d.version === row.version);
    }
    return row.binding === catalog.binding && catalog.lookup({ type:row.type,id:row.id })?.version === row.version;
  });
  if (articles) vault.tree = event.tree;
  if (!applied && event.workspace && event.scope !== "catalog") await workspace.reloadExternal();
  if (articles || (!applied && event.scope !== "inbox")) await catalog.reloadExternal(workspace.list.binding);
  if (!articles) return;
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
      ui.success("文章已在外部被删除或移走，已返回知识库");
    }
  }
}

function SidebarContent() {
  if (inInbox.value) return h(InboxList);
  if (!activeLibrary.value && !ability.active) return null;
  return h(Sidebar, {
    key: activeLibrary.value?.key ?? "abilities",
    library: activeLibrary.value ?? undefined,
    activePath: path.value,
    onCreate: createInFolder,
    onOpen: openDoc,
  });
}

const cleanups: Array<() => void> = [];

function registerCommands() {
  cleanups.push(
    registerCommand({
      id: "app.reload",
      title: "重新加载知识库",
      when: canReload,
      run: () => reload(false),
    }),
    registerCommand({
      id: "app.refresh",
      title: "重新读取全库",
      when: canReload,
      run: () => reload(true),
    }),
    registerCommand({
      id: "app.mcp",
      title: "MCP 服务",
      run: () => {
        ui.closeOverlay();
        ui.mcpOpen = true;
      },
    }),
    registerCommand({
      id: "app.settings",
      title: "设置",
      keys: ["$mod+Comma"],
      run: () => {
        ui.closeOverlay();
        ui.settingsOpen = true;
      },
    }),
    registerCommand({
      id: "inbox.article",
      title: "在收集箱写文章",
      run: () => createDraft(newDraft("article")),
    }),
    registerCommand({
      id: "skill.create",
      title: "新建 Skill",
      run: () => createDraft(newDraft("skill")),
    }),
    registerCommand({ id: "tool.create", title: "新建工具", run: () => createDraft(newDraft("tool")) }),
    registerCommand({ id: "agent.create", title: "新建 Agent", run: () => createDraft(newDraft("agent")) }),
    registerCommand({ id: "workflow.create", title: "新建工作流", run: () => createDraft(newDraft("workflow")) }),
    registerCommand({ id: "bookmark.create", title: "添加收藏", run: () => bookmarks.value?.show() }),
    registerCommand({ id: "bookmark.import", title: "从旧收藏页导入", run: () => bookmarks.value?.show(true) }),
    registerCommand({
      id:"resource.remove", title:"删除当前资料",
      when: () => catalog.detail && !catalog.editing ? true : "请先打开正式资料",
      run: () => editing.value?.showImpact(),
    }),
    registerCommand({
      id:"history.open", title:"版本历史",
      when: () => !catalog.editing && (ability.selected || (inDocs.value && path.value) || catalog.detail) ? true : "请先打开正式资料详情",
      run: async () => {
        if (!await ability.flush()) return;
        await historyDialog.value?.show(ability.selected?.item ?? catalog.detail);
      },
    }),
    registerCommand({
      id: "skill.extract",
      title: "从本文提炼 Skill",
      when: () => docs.doc?.kind === "article" ? true : "请先打开一篇文章",
      run: extractSkill,
    }),
    registerCommand({
      id: "doc.create",
      title: "新建文章",
      when: () => (currentSection() ? true : "先打开一个目录或其中的文章（根层不能建文章）"),
      run: () => {
        const section = currentSection();
        if (section) {
          void newDoc(section);
        }
      },
    }),
    // E-3、U-6：平时自动保存，Ctrl+S 立即存一次（焦点在正文里时由 Marko 的 save 事件触发）
    registerCommand({
      id: "doc.save",
      title: "立即保存",
      keys: ["$mod+KeyS"],
      when: () => memory.dirty || workspace.form || ability.dirty ? true : (!docs.doc ? "没有打开的文章" : docs.dirty ? true : "没有要保存的修改"),
      run: async () => { if (memory.dirty) await memory.flush(); else if (ability.active) await ability.flush(); else if (workspace.form) await workspace.flush(); else await docs.save(); },
    }),
    // S-1、S-5：全文搜索、命令面板
    registerCommand({
      id: "search.global",
      title: "全局搜索",
      keys: ["$mod+KeyK"],
      run: () => palette.value?.show("resources"),
    }),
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
      run: () => { memory.choosing=true; },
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
      when: () => !inProjects.value || "本机项目使用独立的提炼对话",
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
      id: "view.navigation",
      title: "显示 / 隐藏主导航",
      run: toggleNavigation,
    }),
    registerCommand({
      id: "view.sidebar",
      title: "显示 / 隐藏左边栏",
      when: () => hasSidebar.value ? true : "先打开一个资料库",
      run: toggleSidebar,
    }),
    registerCommand({
      id: "view.inspector",
      title: "显示 / 隐藏右边栏",
      when: () => inDocs.value && !!path.value || "请先打开知识库文章",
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
  );
}

function guardNavigation() {
  cleanups.push(
    router.beforeEach(async (to, from) => {
      if (to.name === "docs") {
        const next = destination(typeof to.query.doc === "string" ? to.query.doc : "");
        if (next) return next;
      }
      // 路由变化后文库和资源页可能先后卸载，离开前统一读取原页面的位置。
      leavingTop = scroller.value?.scrollTop ?? 0;
      if (from.fullPath !== to.fullPath && !await memory.flush()) return false;
      if (from.fullPath !== to.fullPath && !await leaveEdit()) return false;
      if (from.name === "inbox" && from.fullPath !== to.fullPath && !await workspace.flushBeforeLeave()) return false;
      const target = typeof to.query.doc === "string" ? to.query.doc : "";
      const source = typeof from.query.doc === "string" ? from.query.doc : "";
      return (to.name === from.name && target === source) || (await docs.flushBeforeLeave());
    }),
  );
}

function connectServices() {
  const subscription = api.vault.onChanged.subscribe(undefined, {
    onData: (event) => void onVaultChanged(event as VaultChangedEvent),
  });
  // U-2：在系统菜单里点的命令（macOS 应用菜单的「设置…」）
  const menuCommands = api.app.onCommand.subscribe(undefined, { onData: (id) => void runCommand(id as string) });
  cleanups.push(() => subscription.unsubscribe(), () => menuCommands.unsubscribe(), jobs.connect(), search.connect(), assistant.connect());

  cleanups.push(projects.connect(),memory.connect());
}

async function loadWorkspace() {
  // X-8 恢复阅读地址需先核对目录，首篇阅读不等待六库摘要。
  const treeReady = vault.loadTree();
  const ready = Promise.all([treeReady, workspace.refresh(), projects.refresh()]);
  const restore = !inDocs.value || path.value ? "" : await lastOpenedDoc(treeReady);
  if (restore && inDocs.value && !path.value) {
    await nav.replaceDoc(restore);
  } else if (path.value && !docs.doc) {
    await treeReady;
    const next = inDocs.value && destination(path.value);
    if (next) await router.replace(next);
    else if (!inAbout.value || hasAbout.value) await docs.open(path.value);
  }
  await ready;
  vault.resetOpenKeys(collectDefaultOpenKeys(vault.tree, path.value));
  await catalog.refresh(workspace.list.binding);
  if (!inDocs.value && !workspace.form) await loadSelection();
}

onMounted(async () => {
  registerCommands();
  guardNavigation();
  connectServices();
  await loadWorkspace();
});

onBeforeUnmount(() => {
  cleanups.forEach((cleanup) => cleanup());
});
</script>

<template>
  <div class="app-shell">
    <WorkspaceNav v-if="navigationDocked" />
    <div
      ref="main"
      class="main"
    >
      <Toolbar
        :class="{ 'traffic-light-inset': mac && !navigationDocked }"
        :title="title"
        :subtitle="subtitle"
        :progress="special || !docs.doc ? null : progress"
        :navigation-docked="navigationDocked"
        :has-sidebar="hasSidebar"
        :sidebar-docked="sidebarDocked"
        :in-docs="inDocs && !!path"
      />
      <ElSplitter
        class="workspace"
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
            <SidebarContent />
          </aside>
        </ElSplitterPanel>
        <ElSplitterPanel
          :size="mainWidth"
          :min="CONTENT_MIN + (floatingInspector ? 0 : DOCK_MIN)"
        >
          <ElSplitter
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
                  <div
                    v-if="activeLibrary && !cardLibrary"
                    class="lib-top"
                  >
                    <LibraryRefresh />
                  </div>
                  <ResourceActions
                    :prepare="leaveEdit"
                  />
                  <ResourceEdit ref="editing">
                    <LibraryRefresh v-if="cardLibrary" />
                  </ResourceEdit>
                  <MemoryPage v-if="inMemory" />
                  <AbilitiesPage v-else-if="inAbilities" />
                  <DraftEditor
                    v-else-if="inInbox"
                    :key="workspace.form?.id"
                  >
                    <template #article>
                      <ReaderView
                        pending
                        :path="workspace.form?.folder + '/index.md'"
                        anchor=""
                        :title="workspace.form?.title ?? ''"
                        :special="false"
                        :scroller="scroller"
                        @editor="onEditor"
                      />
                    </template>
                    <template #preview>
                      <SkillView
                        v-if="workspace.form?.type === 'skill'"
                        :item="workspace.form"
                        :files="workspace.files"
                      />
                      <ResourceView
                        v-else-if="workspace.form"
                        :item="workspace.form"
                        :files="workspace.files"
                      />
                    </template>
                  </DraftEditor>
                  <ProjectPage
                    v-else-if="inProjects"
                    :id="projectId"
                    :key="projectId"
                    :views="{ skill: SkillView, resource: ResourceView }"
                  >
                    <template #memory>
                      <MemoryPage
                        :project-id="projectId"
                        @personal="nav.openPage('memory')"
                      />
                    </template>
                    <template #preview="{ item }">
                      <!-- markdownHtml 与助手共用排版和清理规则，预览不可跟随链接。 -->
                      <!-- eslint-disable vue/no-v-html -->
                      <div
                        v-if="item.type === 'article'"
                        inert
                        v-html="markdownHtml(item.body)"
                      />
                      <!-- eslint-enable vue/no-v-html -->
                      <SkillView
                        v-else-if="item.type === 'skill'"
                        :item="item"
                        :files="[]"
                      />
                      <ResourceView
                        v-else
                        :item="item"
                        :files="[]"
                      />
                    </template>
                  </ProjectPage>
                  <template v-else-if="inAbout">
                    <ElEmpty
                      v-if="!hasAbout"
                      description="关于本站"
                    >
                      <ElButton
                        type="primary"
                        @click="startAbout"
                      >
                        开始写作
                      </ElButton>
                    </ElEmpty>
                    <template v-else>
                      <div class="about-mode">
                        <FileText :size="15" />about.md
                        <div class="about-switch">
                          <ElButton
                            :icon="PenLine"
                            :aria-pressed="!sourceMode"
                            @click="sourceMode = false"
                          >
                            正文
                          </ElButton>
                          <ElButton
                            :icon="CodeXml"
                            :aria-pressed="sourceMode"
                            :disabled="!docs.doc"
                            @click="sourceMode = true"
                          >
                            Markdown
                          </ElButton>
                        </div>
                      </div>
                      <ElInput
                        v-if="sourceMode"
                        type="textarea"
                        aria-label="关于本站 Markdown"
                        class="about-source"
                        :model-value="docs.draft"
                        :autosize="{ minRows: 20 }"
                        @update:model-value="docs.setDraft"
                      />
                      <ReaderView
                        v-else
                        ref="reader"
                        :path="path"
                        anchor=""
                        :title="title"
                        special
                        :scroller="scroller"
                        @editor="onEditor"
                      />
                    </template>
                  </template>
                  <HomePage v-else-if="!activeLibrary" />
                  <template v-else-if="!inDocs">
                    <BookmarkCards v-if="cardLibrary && !catalog.detail && !catalog.readProblem">
                      <LibraryRefresh />
                    </BookmarkCards>
                    <template v-else-if="!catalog.editing && (!cardLibrary || catalog.readProblem)">
                      <section
                        v-if="folder"
                        class="sb-skill"
                      >
                        <h1>{{ title }}</h1>
                        <ul class="sb-skill-list">
                          <li
                            v-for="row in branch"
                            :key="row.id"
                            :draggable="!row.children"
                            @dragstart="branchAction($event,row)"
                            @dragend="endResourceDrag"
                            @contextmenu.prevent="branchAction($event,row)"
                          >
                            <ElButton
                              link
                              type="primary"
                              @click="openBranch(row)"
                            >
                              {{ row.title }}
                            </ElButton>
                          </li>
                          <li v-if="!branch.length">
                            暂无资料
                          </li>
                        </ul>
                      </section>
                      <SkillView
                        v-else-if="catalog.detail?.type === 'skill' && catalog.detail.draft"
                        :key="catalog.detail.id"
                        :detail="catalog.detail"
                        :item="catalog.detail.draft"
                        :files="catalog.detail.files"
                      />
                      <ResourceView
                        v-else-if="catalog.detail?.draft"
                        :key="catalog.detail.id"
                        :detail="catalog.detail"
                        :item="catalog.detail.draft"
                        :files="catalog.detail.files"
                      />
                      <ElEmpty
                        v-else
                        :description="catalog.readProblem || catalog.problem || workspace.problem || `${activeLibrary.title}暂无资料`"
                      />
                    </template>
                  </template>
                  <ElEmpty
                    v-else-if="!path"
                    description="暂无文章"
                  />
                  <ReaderView
                    v-else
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
        </ElSplitterPanel>
      </ElSplitter>
    </div>

    <!-- U-5 窄窗口：从两侧滑出，浮在正文上；点外面或打开文章后收回 -->
    <ElDrawer
      :model-value="floatingNavigation && ui.overlay === 'navigation'"
      direction="ltr"
      size="230px"
      :with-header="false"
      class="sololog-overlay"
      @update:model-value="ui.overlay === 'navigation' && ui.closeOverlay()"
    >
      <WorkspaceNav />
    </ElDrawer>
    <ElDrawer
      :model-value="sidebarOverlay"
      direction="ltr"
      size="280px"
      :with-header="false"
      class="sololog-overlay"
      @update:model-value="sidebarOverlay && ui.closeOverlay()"
    >
      <SidebarContent />
    </ElDrawer>
    <ElDrawer
      :model-value="inspectorOverlay"
      direction="rtl"
      size="280px"
      :with-header="false"
      class="sololog-overlay"
      @update:model-value="inspectorOverlay && ui.closeOverlay()"
    >
      <Inspector
        :outline="hasOutline"
        :properties="hasProperties"
        @select="reader?.recordAnchor($event)"
      />
    </ElDrawer>
    <ElDrawer
      :model-value="ui.overlay === 'assistant'"
      direction="rtl"
      size="min(368px, 94vw)"
      title="AI 助手"
      :modal="false"
      modal-penetrable
      :lock-scroll="false"
      class="sololog-overlay assistant-drawer"
      @update:model-value="ui.overlay === 'assistant' && ui.closeOverlay()"
    >
      <AssistantPanel />
    </ElDrawer>
    <SettingsDialog @saved="onSettingsSaved">
      <template #memory>
        <MemoryPane />
      </template>
    </SettingsDialog>
    <BookmarkDialog ref="bookmarks" />
    <InstallDialog />
    <HistoryDialog ref="historyDialog" />
    <ElDialog
      :model-value="!!extraction"
      :title="extraction?.source ? '从本文提炼 Skill' : '从回答提炼 Skill'"
      width="min(740px, 90vw)"
      @close="extraction = null"
    >
      <SkillView
        v-if="extraction"
        :item="extraction"
        :files="[]"
      />
      <template #footer>
        <ElButton @click="extraction = null">
          取消
        </ElButton>
        <ElButton
          type="primary"
          @click="extraction && createDraft(extraction)"
        >
          存入收集箱
        </ElButton>
      </template>
    </ElDialog>
    <!-- A-4 选中文字后浮出的划词菜单：一直都有；换了编辑器就重建；菜单放在正文区的滚动容器里 -->
    <SelectionBubble
      v-if="liveEditor && scroller"
      :key="liveEditor.serial"
      :editor="liveEditor.editor"
      :container="scroller"
    />
    <OrganizeDialog v-model:doc-path="organizeDoc" />
    <ConflictDialog />
    <MemoryUpload @library="jobs.openPanel('upload')" />
    <JobPanel :save-resource="async () => { await editing?.save(); }" />
    <CommandPalette ref="palette" />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
}

.sidebar-dock {
  height: 100%;
  background: var(--sidebar-bg);
}

.main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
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
.lib-top { display:flex; justify-content:flex-end; padding: 14px 28px 0; }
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

/* U-5 右侧抽屉及其遮罩为系统标题栏留出可点击区域。 */
.is-drawer:has(> .el-drawer.rtl) {
  clip-path: inset(max(var(--toolbar-height), env(titlebar-area-height, 0px)) 0 0);
}
.is-drawer > .el-drawer.rtl {
  top: max(var(--toolbar-height), env(titlebar-area-height, 0px));
  bottom: 0;
  height: auto;
  max-height: calc(100% - max(var(--toolbar-height), env(titlebar-area-height, 0px)));
}
.is-drawer > .sololog-overlay.el-drawer.rtl { bottom: 8px; }

.assistant-drawer .el-drawer__header { padding: 14px 14px 10px; margin: 0; color: var(--text); }
.assistant-drawer .el-drawer__body { padding: 0 14px 14px; overflow: hidden; }
.about-mode {
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  font-size: var(--font-size-ui);
  gap: 7px;
  padding: 16px clamp(18px, 3vw, 42px) 0;
}
.about-switch { margin-left: auto; display: flex; padding: 3px; border-radius: var(--radius-group); background: var(--group-bg); }
.about-switch .el-button { background: transparent; color: inherit; margin: 0; border: 0; }
.about-switch .el-button[aria-pressed=true] { background: var(--window-bg); color: var(--text); box-shadow: var(--shadow-group); }
.about-source { display: block; max-width: 900px; padding: 24px; margin: auto; }
.about-source textarea { font-family: monospace; line-height: 1.7; }
.sololog-overlay .sb-nav {
  width: 100%;
}
</style>
