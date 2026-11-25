import type { Doc, DocProps } from "@sololog/core/contract";
import { ElMessageBox } from "element-plus";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, errorCode, messageOf } from "../api/index.ts";
import { useUiStore } from "./ui.ts";

/** 通用规则 3 的提示文字 */
export const DISCARD_MESSAGE = "当前有未保存修改，继续将丢失这些修改。是否继续？";

/**
 * 当前打开的文章（R-1、R-10、E-1～E-6）：载入的内容、正在编辑的草稿、保存、重置、冲突。
 * 「有未保存修改」的确认（通用规则 3）都经 confirmDiscard()。
 */
export const useDocStore = defineStore("doc", () => {
  const ui = useUiStore();
  const doc = ref<Doc | null>(null);
  /** 编辑器里的正文 */
  const draft = ref("");
  const loading = ref(false);
  const error = ref("");
  const saving = ref(false);
  /** E-6：保存时版本号对不上，或外部改了正在编辑的文章；这是文件里现在的版本 */
  const conflict = ref<Doc | null>(null);
  let sequence = 0;
  /** 对当前文章的写（保存、改属性）一个接一个来，后一个用前一个写完后的版本号（docs/architecture.md 3.3 节） */
  let writes: Promise<unknown> = Promise.resolve();

  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = writes.then(task, task);
    writes = run.catch(() => undefined);
    return run;
  }

  /** E-2：正文和载入时不一样就是有未保存修改（Marko 2.0 原样输出 Markdown，没改过的正文和载入的一字不差） */
  const dirty = computed(() => doc.value !== null && draft.value !== doc.value.body);

  function load(next: Doc): void {
    doc.value = next;
    draft.value = next.body;
    conflict.value = null;
  }

  /** 打开一篇文章；连续打开时只认最后一次 */
  async function open(path: string): Promise<boolean> {
    const current = ++sequence;
    loading.value = true;
    error.value = "";
    try {
      const result = await api.doc.read.query({ path });
      if (current !== sequence) {
        return false;
      }
      load(result);
      // 记真实的写法（地址里的可能只是大小写不同）
      void api.state.opened.mutate({ path: result.path }).catch(() => undefined);
      return true;
    } catch (failure) {
      if (current !== sequence) {
        return false;
      }
      doc.value = null;
      draft.value = "";
      error.value = messageOf(failure, "读取文章失败");
      return false;
    } finally {
      if (current === sequence) {
        loading.value = false;
      }
    }
  }

  function setDraft(text: string): void {
    draft.value = text;
  }

  /**
   * E-3 保存：成功提示「文章已保存」；版本号对不上时打开冲突窗口（E-6）；失败时正文和未保存状态都不变。
   * 正在写属性时排在它后面，用它写完后的版本号。
   */
  async function save(options: { version?: string } = {}): Promise<boolean> {
    const target = doc.value;
    if (!target || saving.value) {
      return false;
    }
    saving.value = true;
    return serialized(() => saveNow(target.path, options)).finally(() => {
      saving.value = false;
    });
  }

  /** 存的是按保存时打开着的那篇（path）；排队期间换了文章就不存（换文章时已经问过「继续将丢失这些修改」） */
  async function saveNow(path: string, options: { version?: string }): Promise<boolean> {
    const current = doc.value;
    if (!current || current.path !== path) {
      return false;
    }
    try {
      const body = draft.value;
      const { version } = await api.doc.save.mutate({ path: current.path, body, version: options.version ?? current.version });
      if (doc.value?.path === current.path) {
        doc.value = { ...doc.value, body, version };
        conflict.value = null;
      }
      ui.success("文章已保存");
      return true;
    } catch (failure) {
      if (errorCode(failure) === "conflict") {
        await showConflict();
      } else {
        ui.error(messageOf(failure, "保存失败"));
      }
      return false;
    }
  }

  /**
   * 改属性（E-7、L-12）：改的是 path 这篇（改的时候打开着的那篇），和保存排在同一个队列里。
   * 轮到它时这篇还开着，task 拿到它那时的版本号；已经换走了就不带版本号（只改一个字段，不会盖掉别的）。
   * 写完就在队列里更新版本号、属性和标题，排在后面的保存用的是写完后的版本号（docs/architecture.md 3.3 节）。
   */
  function writeProps<T extends { version: string }>(
    path: string,
    task: (version: string | undefined) => Promise<T>,
    applied: Partial<DocProps>,
    title?: string,
  ): Promise<T> {
    return serialized(async () => {
      const result = await task(doc.value?.path === path ? doc.value.version : undefined);
      if (doc.value?.path === path) {
        applyProps(result.version, applied, title);
      }
      return result;
    });
  }

  /** E-5 重置修改 */
  function reset(): void {
    if (doc.value) {
      draft.value = doc.value.body;
    }
  }

  /** E-6：读出文件里现在的版本，打开冲突窗口 */
  async function showConflict(): Promise<void> {
    if (!doc.value) {
      return;
    }
    try {
      conflict.value = await api.doc.read.query({ path: doc.value.path });
    } catch (failure) {
      ui.error(messageOf(failure, "读取文章失败"));
    }
  }

  /** E-6「用我的版本覆盖」：按我的正文保存，front matter 用文件里现在的 */
  async function overwriteWithMine(): Promise<void> {
    const theirs = conflict.value;
    if (theirs && doc.value) {
      doc.value = { ...doc.value, props: theirs.props, title: theirs.title };
      await save({ version: theirs.version });
    }
  }

  /** E-6「放弃我的修改」：载入文件里现在的内容 */
  function discardMine(): void {
    if (conflict.value) {
      load(conflict.value);
      ui.success("已载入文件里现在的内容");
    }
  }

  /** 属性写进文件之后（E-7）：更新版本号、属性和标题，正文的未保存修改不受影响 */
  function applyProps(version: string, props: Partial<DocProps>, title?: string): void {
    if (doc.value) {
      doc.value = { ...doc.value, version, props: { ...doc.value.props, ...props }, title: title ?? doc.value.title };
    }
  }

  /** K-3：文件在外面被改了（版本号变了），没有未保存修改时换成新内容 */
  function replaceFromDisk(next: Doc): void {
    load(next);
  }

  /**
   * 通用规则 3：有未保存修改时问一下，返回要不要继续。只问不改：草稿要等操作真的成功了才丢
   * （换文章时由新文章换掉；重命名、移动、删除、换仓库成功后调用方 reset()），操作失败时修改还在。
   */
  async function confirmDiscard(): Promise<boolean> {
    if (!dirty.value) {
      return true;
    }
    try {
      await ElMessageBox.confirm(DISCARD_MESSAGE, "未保存的修改", {
        type: "warning",
        confirmButtonText: "继续",
        cancelButtonText: "取消",
      });
      return true;
    } catch {
      return false;
    }
  }

  /** 编辑器里现在的正文（保存时原样写进文件，E-3）：有没保存的修改时交给 AI（A-2「当前文章」、A-4「总结全文」） */
  function currentBody(): string {
    return draft.value;
  }

  return {
    doc,
    draft,
    currentBody,
    loading,
    error,
    saving,
    conflict,
    dirty,
    open,
    setDraft,
    save,
    writeProps,
    reset,
    showConflict,
    overwriteWithMine,
    discardMine,
    replaceFromDisk,
    confirmDiscard,
  };
});
