import type { MenuItem, TreeNode } from "@sololog/core/contract";
import { nextTick, type Ref } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useNavigation } from "./navigation.ts";
import { useDocStore } from "../stores/doc.ts";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";
import { askName, confirmDanger } from "../components/confirm.ts";
import type MoveDialog from "../features/library/MoveDialog.vue";
import type SectionPropsDialog from "../features/library/SectionPropsDialog.vue";

export interface LibraryDialogs {
  move: Ref<InstanceType<typeof MoveDialog> | null>;
  sectionProps: Ref<InstanceType<typeof SectionPropsDialog> | null>;
}

/** 文章去掉 .md 的文件名（重命名时的初始值） */
function baseName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/**
 * 文库的结构操作（L-7～L-12）：随时可用（通用规则 10）。
 * 动到当前文章（或它所在的目录）时受通用规则 3 约束：先存好（docs.flushBeforeLeave()），做完后仍然打开着它（删除时回首页）。
 * 存不进去时只是问一下；操作成功了才丢掉没存进去的修改（docs.reset()），失败时修改还在。
 */
export function useLibraryActions(dialogs: LibraryDialogs) {
  const nav = useNavigation();
  const docs = useDocStore();
  const vault = useVaultStore();
  const ui = useUiStore();

  const current = () => nav.currentPath.value;
  const isInside = (section: string) => current() === section || current().startsWith(`${section}/`);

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

  /** L-7 新建文章：在哪个目录下、填文件名；建好后打开它 */
  function newDoc(section: TreeNode): Promise<void> {
    return run(async () => {
      const name = await askName(`在「${section.title}」目录下新建文章，填文件名：`, "新建文章");
      if (name === null) return;
      const { path } = await api.doc.create.mutate({ section: section.path ?? "", name });
      vault.expand([section.key]);
      await vault.loadTree(true);
      await nav.openDoc(path);
      await done("文章创建成功");
    }, "新建文章失败");
  }

  /** L-8 重命名文章：改的是文件名 */
  function renameDoc(node: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      const name = await askName("新的文件名（标题在文章属性里改）：", "重命名文章", baseName(path));
      if (name === null || (path === current() && !(await docs.flushBeforeLeave()))) return;
      const result = await api.doc.rename.mutate({ path, name });
      if (path === current()) {
        docs.reset();
        await nav.replaceDoc(result.path);
      }
      await done("文章已重命名");
    }, "重命名失败");
  }

  /** L-9 移动文章：拖到目录上，或「移动到…」选目标 */
  function moveDoc(node: TreeNode, target?: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      const section = target ? (target.path ?? "") : await dialogs.move.value?.pick(node);
      if (section === null || section === undefined) return;
      if (path === current() && !(await docs.flushBeforeLeave())) {
        await vault.loadTree(true);
        return;
      }
      const result = await api.doc.move.mutate({ path, section });
      if (result.path === path) {
        await vault.loadTree(true);
        return;
      }
      if (path === current()) {
        docs.reset();
        await nav.replaceDoc(result.path);
      }
      await done("文章移动成功");
    }, "移动失败");
  }

  /** L-10 删除文章：移到回收站 */
  function trashDoc(node: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      if (!(await confirmDanger(`确认删除文章「${node.title}」吗？文件会移到回收站。`, "删除文章"))) return;
      if (path === current() && !(await docs.flushBeforeLeave())) return;
      await api.doc.trash.mutate({ path });
      if (path === current()) {
        docs.reset();
        await nav.openDoc("");
      }
      await done("文章已删除");
    }, "删除失败");
  }

  /** L-11 新建目录：parent 为 null 时建在 docs/ 第一层 */
  function newSection(parent: TreeNode | null): Promise<void> {
    return run(async () => {
      const where = parent ? `在「${parent.title}」下新建子目录` : "在第一层新建目录";
      const name = await askName(`${where}，填名称：`, "新建目录");
      if (name === null) return;
      await api.section.create.mutate({ parent: parent?.path ?? "", name });
      if (parent) vault.expand([parent.key]);
      await done("目录创建成功");
    }, "新建目录失败");
  }

  /** 目录改名、挪位置后，当前文章的新路径 */
  async function followSection(from: string, to: string): Promise<void> {
    if (isInside(from)) {
      docs.reset();
      await nav.replaceDoc(to + current().slice(from.length));
    }
  }

  function renameSection(node: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      const name = await askName("新的文件夹名（标题在目录属性里改）：", "重命名目录", path.split("/").pop() ?? "");
      if (name === null || (isInside(path) && !(await docs.flushBeforeLeave()))) return;
      const result = await api.section.rename.mutate({ path, name });
      await followSection(path, result.path);
      await done("目录已重命名");
    }, "重命名失败");
  }

  function moveSection(node: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      const parent = await dialogs.move.value?.pick(node);
      if (parent === null || parent === undefined || (isInside(path) && !(await docs.flushBeforeLeave()))) return;
      const result = await api.section.move.mutate({ path, parent });
      await followSection(path, result.path);
      await done("目录移动成功");
    }, "移动失败");
  }

  /** L-11 删除目录：空的直接确认；有内容时写明有几篇文章、几个子目录 */
  function trashSection(node: TreeNode): Promise<void> {
    return run(async () => {
      const path = node.path ?? "";
      const stats = await api.section.stats.query({ path });
      const message =
        stats.articles === 0 && stats.sections === 0
          ? `确认删除目录「${node.title}」吗？`
          : `目录「${node.title}」里有 ${stats.articles} 篇文章、${stats.sections} 个子目录，确认整个移到回收站吗？`;
      if (!(await confirmDanger(message, "删除目录"))) return;
      if (isInside(path) && !(await docs.flushBeforeLeave())) return;
      await api.section.trash.mutate({ path });
      if (isInside(path)) {
        docs.reset();
        await nav.openDoc("");
      }
      await done("目录已删除");
    }, "删除失败");
  }

  async function popup(items: MenuItem[]): Promise<string | null> {
    try {
      return await api.menu.popup.mutate({ items });
    } catch {
      return null;
    }
  }

  /** 右键菜单（L-8、L-11）：系统原生的菜单 */
  async function contextMenu(node: TreeNode | null): Promise<void> {
    if (node === null) {
      if ((await popup([{ id: "newSection", label: "新建目录" }])) === "newSection") await newSection(null);
      return;
    }
    if (node.type === "article") {
      const choice = await popup([
        { id: "rename", label: "重命名…" },
        { id: "move", label: "移动到…" },
        { id: "sep", label: "", separator: true },
        { id: "trash", label: "删除…" },
      ]);
      if (choice === "rename") await renameDoc(node);
      if (choice === "move") await moveDoc(node);
      if (choice === "trash") await trashDoc(node);
      return;
    }
    const choice = await popup([
      { id: "newDoc", label: "新建文章…" },
      { id: "newSection", label: "新建子目录…" },
      { id: "sep1", label: "", separator: true },
      { id: "rename", label: "重命名…" },
      { id: "move", label: "移动到…" },
      { id: "props", label: "属性…" },
      { id: "sep2", label: "", separator: true },
      { id: "trash", label: "删除…" },
    ]);
    if (choice === "newDoc") await newDoc(node);
    if (choice === "newSection") await newSection(node);
    if (choice === "rename") await renameSection(node);
    if (choice === "move") await moveSection(node);
    if (choice === "props") await dialogs.sectionProps.value?.show(node);
    if (choice === "trash") await trashSection(node);
  }

  return { newDoc, renameDoc, moveDoc, trashDoc, newSection, renameSection, moveSection, trashSection, contextMenu };
}
