import { isStandalonePage, type Doc, type DocProps } from "@sololog/core/contract";
import { useDebounceFn, useTimeoutFn } from "@vueuse/core";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, errorCode, messageOf } from "../api/index.ts";
import { confirmDanger } from "../components/confirm.ts";
import { type UiMessage, useUiStore } from "./ui.ts";

/** 通用规则 3 的提示文字：存不进去时才问 */
export const LEAVE_MESSAGE = "这篇文章的修改没能保存，继续会丢掉这些修改。是否继续？";

/** 停手多久自动保存（E-3） */
export const AUTOSAVE_MS = 1000;
/** 「已保存」显示多久（E-3） */
export const SAVED_MS = 2000;

/**
 * 保存状态（docs/architecture.md 3.8 节）：idle 没改、pending 停手等存、saving 正在写、saved 刚存好（2 秒后回 idle）、
 * failed 写不进去、conflict 文件在别处被改过（E-6，处理之前不再自动存）
 */
export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "failed" | "conflict";

/**
 * 当前打开的文章（R-1、R-10、E-2～E-6、E-12）：载入的内容、编辑器里的正文、自动保存、冲突。
 * 离开前先存好（通用规则 3）都经 flushBeforeLeave()。
 */
export const useDocStore = defineStore("doc", () => {
  const ui = useUiStore();
  /** 上一次读到、写进去的内容和版本号 */
  const doc = ref<Doc | null>(null);
  /** 编辑器里的正文 */
  const draft = ref("");
  const loading = ref(false);
  const error = ref("");
  const status = ref<SaveStatus>("idle");
  /** E-6：文件里现在的版本（保存时版本号对不上，或外面改了这边还没存的文章） */
  const conflict = ref<Doc | null>(null);
  /** 冲突窗口开着没有：不选就关掉时还留在 conflict，工具栏的「有冲突」再打开它 */
  const conflictOpen = ref(false);
  /** 「用我的版本覆盖」没写进去的原因（显示在冲突窗口里，可以再点一次） */
  const conflictError = ref("");
  let sequence = 0;
  /** 每载入一次加一：之前那篇晚到的保存结果不再改状态 */
  let generation = 0;
  /** 正在写的那一次（同一篇不并发写） */
  let inflight: Promise<void> | null = null;
  /** 保存失败时给出的消息：之后存好了就收掉 */
  let failureMessage: UiMessage | null = null;
  /** 对当前文章的写（保存、改属性）一个接一个来，后一个用前一个写完后的版本号（docs/architecture.md 3.3 节） */
  let writes: Promise<unknown> = Promise.resolve();

  function serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = writes.then(task, task);
    writes = run.catch(() => undefined);
    return run;
  }

  /** 还有没写进文件的修改：编辑器里的正文和上一次读到、写进去的不一样（Marko 2.0 原样输出，没改过的一字不差） */
  const dirty = computed(() => doc.value !== null && draft.value !== doc.value.body);

  /** E-3：停手 1 秒存 */
  const autosave = useDebounceFn(() => saveNow(), AUTOSAVE_MS);
  /** E-3：「已保存」2 秒后消失 */
  const savedTimer = useTimeoutFn(
    () => {
      if (status.value === "saved") {
        status.value = "idle";
      }
    },
    SAVED_MS,
    { immediate: false },
  );

  function load(next: Doc | null): void {
    generation += 1;
    autosave.cancel();
    savedTimer.stop();
    doc.value = next;
    draft.value = next?.body ?? "";
    status.value = "idle";
    clearConflict();
  }

  function clearConflict(): void {
    conflict.value = null;
    conflictOpen.value = false;
    conflictError.value = "";
  }

  /** 保存失败的消息还显示着就收掉：后来存好了，或者改回了原样 */
  function clearFailure(): void {
    if (failureMessage && ui.message === failureMessage) {
      ui.clearMessage();
    }
    failureMessage = null;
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
      if (!isStandalonePage(result.path)) void api.state.opened.mutate({ path: result.path }).catch(() => undefined);
      return true;
    } catch (failure) {
      if (current !== sequence) {
        return false;
      }
      load(null);
      error.value = messageOf(failure, "读取文章失败");
      return false;
    } finally {
      if (current === sequence) {
        loading.value = false;
      }
    }
  }

  /** 编辑器里的正文变了（Marko 的 update:modelValue）：停手 1 秒存；正在写的等它写完再存一次；有冲突时不存 */
  function setDraft(text: string): void {
    draft.value = text;
    if (!doc.value || status.value === "conflict") {
      return;
    }
    if (status.value === "saving") {
      void autosave();
      return;
    }
    if (text === doc.value.body) {
      // 改了又改回去：不写文件
      autosave.cancel();
      clearFailure();
      if (status.value !== "saved") {
        status.value = "idle";
      }
      return;
    }
    status.value = "pending";
    void autosave();
  }

  /** 写的过程中 K-3 可能已经把状态改成了 conflict（经函数读，免得按写之前设的值推断） */
  function inConflict(): boolean {
    return status.value === "conflict";
  }

  /**
   * 写一次（E-3）：带上一次读到、写进去的版本号（覆盖冲突时用 version），写完拿新版本号。
   * 存的是轮到它时还开着的那篇和那时的正文；排队期间换了文章就不存（换文章之前已经先存好，3.8 节）。
   */
  async function writeOnce(version?: string): Promise<void> {
    const target = doc.value;
    if (!target) {
      return;
    }
    const mine = generation;
    const path = target.path;
    let body = "";
    status.value = "saving";
    savedTimer.stop();
    try {
      const written = await serialized(async () => {
        const current = doc.value;
        if (mine !== generation || !current || current.path !== path) {
          return null;
        }
        body = draft.value;
        return (await api.doc.save.mutate({ path, body, version: version ?? current.version })).version;
      });
      if (written === null || mine !== generation || !doc.value) {
        return;
      }
      doc.value = { ...doc.value, body, version: written };
      clearFailure();
      // 写的时候外面又改了（K-3 已经打开冲突窗口）：留在冲突里
      if (inConflict()) {
        return;
      }
      clearConflict();
      if (draft.value === body) {
        status.value = "saved";
        savedTimer.start();
      } else {
        // 写的时候又改了：停手 1 秒再存
        status.value = "pending";
        void autosave();
      }
    } catch (failure) {
      // 换了文章，或者写的时候 K-3 已经报了冲突（冲突窗口开着）：不再改状态
      if (mine !== generation || inConflict()) {
        return;
      }
      if (errorCode(failure) === "conflict") {
        status.value = "conflict";
        await showConflict();
        return;
      }
      if (version !== undefined) {
        // 覆盖没写进去（文件被占用、仓库正忙）：还在冲突里，窗口开着，可以再点一次
        status.value = "conflict";
        conflictError.value = messageOf(failure, "保存失败");
        return;
      }
      status.value = "failed";
      ui.error(messageOf(failure, "保存失败"), { label: "重试", run: () => void save() });
      failureMessage = ui.message;
    }
  }

  /** 马上存：停掉计时，等正在写的写完；正文和上一次读到、写进去的一样就不写；有冲突时不存 */
  async function saveNow(): Promise<void> {
    autosave.cancel();
    while (inflight) {
      await inflight;
    }
    const current = doc.value;
    if (!current || status.value === "conflict") {
      return;
    }
    if (draft.value === current.body) {
      if (status.value === "pending" || status.value === "failed") {
        status.value = "idle";
      }
      return;
    }
    inflight = writeOnce().finally(() => {
      inflight = null;
    });
    await inflight;
  }

  /** Ctrl+S（U-6）、「保存失败」的重试：马上存；有冲突时重新打开冲突窗口（E-6） */
  async function save(): Promise<void> {
    if (status.value === "conflict") {
      await showConflict();
      return;
    }
    await saveNow();
  }

  /**
   * 离开前先存好（通用规则 3、E-4）：pending 的马上存、等正在写的写完；存不进去（failed、conflict）时才问。
   * 返回要不要接着做。只问不丢：修改要等操作做成了才丢（换文章时由新文章换掉；重命名、移动、删除成功后调用方 reset()，换仓库成功后 close()）。
   */
  async function flushBeforeLeave(): Promise<boolean> {
    // 写的时候又打了字（文件被占用时一次写要等好几秒）：接着存，存完才走
    do {
      await saveNow();
    } while (status.value === "pending");
    // 冲突里又改回了原样：没有要丢的
    if ((status.value !== "failed" && status.value !== "conflict") || !dirty.value) {
      return true;
    }
    return confirmDanger(LEAVE_MESSAGE, "修改没能保存", "继续");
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

  /** 丢掉没写进文件的修改：重命名、移动、删除做成了以后（通用规则 3 已经问过） */
  function reset(): void {
    load(doc.value);
  }

  /** 换仓或离开文库（C-1、WS-02）：取消尚未返回的读取，不让旧文章重新出现。 */
  function close(): void {
    sequence += 1;
    loading.value = false;
    load(null);
  }

  /** E-6：读出文件里现在的版本，打开冲突窗口 */
  async function showConflict(): Promise<void> {
    const current = doc.value;
    if (!current) {
      return;
    }
    try {
      const theirs = await api.doc.read.query({ path: current.path });
      if (doc.value?.path === current.path && status.value === "conflict") {
        conflict.value = theirs;
        conflictOpen.value = true;
        conflictError.value = "";
      }
    } catch (failure) {
      if (errorCode(failure) === "not_found" && doc.value?.path === current.path) {
        fileGone();
        return;
      }
      ui.error(messageOf(failure, "读取文章失败"));
    }
  }

  /** K-3：文件在外面没了、这边还有没写进去的修改：提示一下；冲突也就不存在了，接着自动保存，会重新创建它 */
  function fileGone(): void {
    ui.error("这篇文章的文件已经不在了，接着保存会重新创建它");
    if (status.value === "conflict") {
      clearConflict();
      status.value = "pending";
      void autosave();
    }
  }

  /** K-3：外面改了正在看的文章，这边还有没写进文件的修改：不覆盖，打开冲突窗口（E-6） */
  function markConflict(theirs: Doc): void {
    autosave.cancel();
    savedTimer.stop();
    status.value = "conflict";
    conflict.value = theirs;
    conflictOpen.value = true;
    conflictError.value = "";
  }

  /** E-6「用我的版本覆盖」：按我的正文保存，front matter 用文件里现在的 */
  async function overwriteWithMine(): Promise<void> {
    while (inflight) {
      await inflight;
    }
    const theirs = conflict.value;
    if (!theirs || !doc.value || status.value !== "conflict") {
      return;
    }
    doc.value = { ...doc.value, props: theirs.props, title: theirs.title };
    conflictError.value = "";
    inflight = writeOnce(theirs.version).finally(() => {
      inflight = null;
    });
    await inflight;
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

  /** 编辑器里现在的正文（保存时原样写进文件，E-3）：有没保存的修改时交给 AI（A-2「当前文章」） */
  function currentBody(): string {
    return draft.value;
  }

  return {
    doc,
    draft,
    currentBody,
    loading,
    error,
    status,
    conflict,
    conflictOpen,
    conflictError,
    dirty,
    open,
    setDraft,
    save,
    saveNow,
    flushBeforeLeave,
    writeProps,
    reset,
    close,
    showConflict,
    markConflict,
    fileGone,
    overwriteWithMine,
    discardMine,
    replaceFromDisk,
  };
});
