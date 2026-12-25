import type { TreeNode } from "@sololog/core/contract";
import { nextTick, type Ref } from "vue";
import { api, messageOf } from "../api/index.ts";
import type FolderRemoval from "../components/FolderRemoval.vue";
import { useWorkspaceStore } from "../stores/workspace.ts";
import { folderMenu, followFolder, popup } from "./folderActions.ts";
import { useNavigation } from "./navigation.ts";
import { useDocStore } from "../stores/doc.ts";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";
import { folderPaths } from "../stores/treeUtils.ts";
import { askName, confirmDanger, confirmExposure } from "../components/confirm.ts";
import type MoveDialog from "../components/MoveDialog.vue";
import type SectionPropsDialog from "../features/library/SectionPropsDialog.vue";

export interface LibraryDialogs {
  removal: Ref<InstanceType<typeof FolderRemoval> | null>;
  move: Ref<InstanceType<typeof MoveDialog> | null>;
  sectionProps: Ref<InstanceType<typeof SectionPropsDialog> | null>;
}

/** PUB-01：移动的目标在确认后才可提交。拖动已改变的树在取消时由调用方恢复。 */
async function canMove(node: TreeNode, destination: string, affected: boolean): Promise<boolean> {
  if (affected && !await useDocStore().flushBeforeLeave()) return false;
  return confirmExposure(useVaultStore().tree, node, destination);
}

/** AI-02 和 L-10 共用确认。当前文章有修改先处理，在真正移除前再核对指定的版本。 */
async function canTrash(node: TreeNode, current: () => string, verify?: () => Promise<void>):Promise<boolean> {
  const confirmed = await confirmDanger(`确认删除文章「${node.title}」吗？文件会移到回收站。`, "删除文章");
  if (!confirmed) return false;
  if (node.path === current() && !await useDocStore().flushBeforeLeave()) return false;
  await verify?.();
  return true;
}

/** 文章去掉 .md 的文件名（重命名时的初始值） */
function baseName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** L-7、L-11：目录加号、右键菜单和命令面板共用写入与定位。 */
export function useDocumentCreation(nav = useNavigation()) {
  const vault = useVaultStore();
  const ui = useUiStore();
  return async (mode: "article" | "folder", parent: string, name: string): Promise<void> => {
    const result = mode === "article"
      ? await api.doc.create.mutate({ section:parent, name })
      : await api.section.create.mutate({ parent, name });
    if (parent) vault.expand(folderPaths(parent).map(path => "section:" + path));
    await vault.loadTree(true);
    if (mode === "article") await nav.openDoc(result.path);
    await nextTick();
    ui.success(mode === "article" ? "文章创建成功" : "目录创建成功");
  };
}

/** 操作失败时保留未保存的内容，重读目录树撤销拖动等临时变化。 */
function useActionContext() {
  const nav = useNavigation();
  const create = useDocumentCreation(nav);
  const docs = useDocStore();
  const vault = useVaultStore();
  const ui = useUiStore();

  const current = () => nav.currentPath.value;

  const isInside = (section: string) => current() === section || current().startsWith(`${section}/`);

  /** 目录改名、挪位置后，当前文章的新路径 */
  async function followSection(from: string, to: string): Promise<void> {
    if (isInside(from)) {
      docs.reset();
      if (to) vault.expand(folderPaths(to).map(path => "section:" + path));
      await nav.replaceDoc(followFolder(current(), from, to));
    }
  }

  async function followDoc(from: string, to: string) {
    if (from !== current()) return;
    docs.reset();
    await nav.replaceDoc(to);
  }

  /** 做完之后：重读目录树、提示；消息在导航之后再给，免得被换文章时清掉 */
  async function done(message: string): Promise<void> {
    await vault.loadTree(true);
    await nextTick();
    ui.success(message);
  }

  async function run(action: () => Promise<void>, failure: string): Promise<void> {
    try {
      await action();
    } catch (error) {
      ui.error(messageOf(error, failure));
      await vault.loadTree(true);
    }
  }

  return { nav, create, docs, vault, ui, current, done, run, followDoc, isInside, followSection };
}

type ActionContext = ReturnType<typeof useActionContext>;

/** L-7、L-9、L-10 命令、助手与目录菜单共用。只有写入成功后才重置当前文章。 */
export function useArticleActions(context = useActionContext()) {
  const { nav, create, docs, vault, current, done, run, followDoc } = context;

  /** L-7 新建文章：在哪个目录下、填文件名；建好后打开它 */
  function newDoc(section: TreeNode): Promise<void> {
    return run(async () => {
      const name = await askName(`在「${section.title}」目录下新建文章，填文件名：`, "新建文章");
      if (name === null) return;
      await create("article", section.path ?? "", name);
    }, "新建文章失败");
  }

  /** L-9 移动文章：拖到目录上，或「移动到…」选目标 */
  function moveDoc(node: TreeNode, section: string): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      if (!await canMove(node, section, path === current())) {
        await vault.loadTree(true);
        return;
      }
      const result = await api.doc.move.mutate({ path, section });
      if (result.path === path) {
        await vault.loadTree(true);
        return;
      }
      await followDoc(path, result.path);
      await done("文章移动成功");
    }, "移动失败");
  }

  /** L-10 删除文章：移到回收站 */
  function trashDoc(node: TreeNode, verify?: () => Promise<void>): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      if (!await canTrash(node, current, verify)) return;
      await api.doc.trash.mutate({ path });
      if (path === current()) {
        docs.reset();
        await nav.openDoc("");
      }
      await done("文章已删除");
    }, "删除失败");
  }

  return { newDoc, moveDoc, trashDoc };
}

/** L-8 重命名文章：改的是文件名 */
function renameDoc(node: TreeNode, context: ActionContext): Promise<void> {
  const { run, current, docs, followDoc, done } = context;
  return run(async () => {
    const path = node.path ?? "";
    const name = await askName("新的文件名（标题在文章属性里改）：", "重命名文章", baseName(path));
    if (name === null || (path === current() && !(await docs.flushBeforeLeave()))) return;
    const result = await api.doc.rename.mutate({ path, name });
    await followDoc(path, result.path);
    await done("文章已重命名");
  }, "重命名失败");
}

/** L-11 新建目录：parent 为 null 时建在 docs/ 第一层 */
function newSection(parent: TreeNode | null, { run, create }: ActionContext) {
  return run(async () => {
    const where = parent ? `在「${parent.title}」下新建子目录` : "在第一层新建目录";
    const name = await askName(`${where}，填名称：`, "新建目录");
    if (name === null) return;
    await create("folder", parent?.path ?? "", name);
  }, "新建目录失败");
}

function renameSection(node: TreeNode, context: ActionContext) {
  const { run, docs, isInside, followSection, done } = context;
  return run(async () => {
    const path = node.path ?? "";
    const name = await askName("新的文件夹名（标题在目录属性里改）：", "重命名目录", path.split("/").pop() ?? "");
    if (name === null || (isInside(path) && !(await docs.flushBeforeLeave()))) return;
    const result = await api.section.rename.mutate({ path, name });
    await followSection(path, result.path);
    await done("目录已重命名");
  }, "重命名失败");
}

function moveSection(node: TreeNode, context: ActionContext, dialogs: LibraryDialogs) {
  const { run, isInside, followSection, done } = context;
  return run(async () => {
    const path = node.path ?? "";
    const parent = await dialogs.move.value?.pick(node);
    if (parent == null || !await canMove(node, parent, isInside(path))) return;
    const result = await api.section.move.mutate({ path, parent });
    await followSection(path, result.path);
    await done("目录移动成功");
  }, "移动失败");
}

/** L-11 先保存，再按本次预览的版本删除。保留时目录页本身不提升。 */
async function trashSection(node: TreeNode, context: ActionContext, dialogs: LibraryDialogs) {
  const { nav, docs, vault, ui, current, isInside, followSection } = context;
  const path = node.path;
  if (!path) return;
  if (isInside(path) && !await docs.flushBeforeLeave()) return;
  const input = { path, binding: useWorkspaceStore().list.binding };
  const impact = await api.section.impact.query(input);
  const action = await dialogs.removal.value?.choose(node.title, impact);
  if (!action) return;
  const result = await api.section.remove.mutate({ ...input, action, version: impact.version, confirmed: true });
  await vault.loadTree(true);
  if (action === "keep" && current() !== node.indexPath) await followSection(path, result.folder);
  else if (isInside(path)) {
    docs.reset();
    await nav.openDoc("");
  }
  await nextTick();
  ui.success("目录已删除");
}

function useArticleMenu(context: ActionContext, dialogs: LibraryDialogs) {
  const { newDoc, moveDoc, trashDoc } = useArticleActions(context);

  async function articleMenu(node: TreeNode) {
    const choice = await popup([
      { id: "rename", label: "重命名…" },
      { id: "move", label: "移动到…" },
      { id: "sep", label: "", separator: true },
      { id: "trash", label: "删除…" },
    ]);
    if (choice === "rename") await renameDoc(node, context);
    if (choice === "move") {
      const section = await dialogs.move.value?.pick(node);
      if (section != null) await moveDoc(node, section);
    }
    if (choice === "trash") await trashDoc(node);
  }
  return { newDoc, moveDoc, trashDoc, articleMenu };
}

export function useLibraryActions(dialogs: LibraryDialogs) {
  const context = useActionContext();
  const { newDoc, moveDoc, trashDoc, articleMenu } = useArticleMenu(context, dialogs);

  const sectionMenu = new Map<string, (node: TreeNode) => void | Promise<void>>([
    ["newDoc", newDoc],
    ["newSection", node => newSection(node, context)],
    ["rename", node => renameSection(node, context)],
    ["move", node => moveSection(node, context, dialogs)],
    ["props", node => dialogs.sectionProps.value?.show(node)],
    ["trash", node => context.run(() => trashSection(node, context, dialogs), "删除失败")],
  ]);

  /** 右键菜单（L-8、L-11）：系统原生的菜单 */
  async function contextMenu(node: TreeNode | null): Promise<void> {
    if (node === null) {
      if ((await popup([{ id: "newSection", label: "新建目录" }])) === "newSection") await newSection(null, context);
      return;
    }
    if (node.type === "article") return articleMenu(node);
    const choice = await popup(folderMenu(true));
    if (choice) await sectionMenu.get(choice)?.(node);
  }

  return { contextMenu, trashDoc, moveDoc: (node: TreeNode, target: TreeNode) => moveDoc(node, target.path ?? "") };
}
