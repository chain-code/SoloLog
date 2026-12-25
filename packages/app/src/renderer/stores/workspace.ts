import { emptySkill, hasDraftContent, type Draft, type DraftInput, type SkillFile, type WorkspaceList } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref, toRaw, watch } from "vue";
import { api, errorField, messageOf } from "../api/index.ts";
import { matchesDraft } from "./inboxList.ts";
import { confirmDanger } from "../components/confirm.ts";
import { resourceLabels, typeFields } from "./resourceUtils.ts";

export function newDraft(type: DraftInput["type"]): DraftInput {
  return {
    type, id: crypto.randomUUID(), title: "", body: "", private: true, folder: "",
    skill: { ...emptySkill(), steps: [""] },
    ...typeFields(type),
  };
}

export function draftLabel(item: Pick<DraftInput, "title" | "type">): string {
  return item.title.trim() || ("未命名" + (item.type === "skill" || item.type === "agent" ? " " : "") + resourceLabels[item.type]);
}

export function draftOrigin(item: Pick<DraftInput,"source" | "answer" | "kind">) {
  if (item.kind) return { mcp:"MCP 投递", project:"项目提炼", run:"运行结果" }[item.kind];
  if (item.answer) return "AI 对话";
  return item.source ? "文章提炼" : "手工新建";
}

export interface Attachment {
  path: string;
  purpose: string;
  base64: string;
}

export function readData(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("读取附件失败，请重新选择文件"));
    reader.readAsDataURL(file);
  });
}

/** WS-03 IN-01～03：仅一份正在编辑的内容。写入按版本串行，异步回执只推进版本，不替换输入。 */
export const useWorkspaceStore = defineStore("workspace", () => {
  const list = ref<WorkspaceList>({ binding: "", drafts: [] });
  const query = ref("");
  const filter = ref<"all" | DraftInput["type"]>("all");
  const filtered = computed(() => list.value.drafts.filter(item => matchesDraft(item, query.value, filter.value, draftOrigin(item))));
  const noMatches = computed(() => (filter.value !== "all" || !!query.value.trim()) && !filtered.value.length);
  function clearFilter() {
    query.value = "";
    filter.value = "all";
  }
  const form = ref<DraftInput | null>(null);
  const files = ref<SkillFile[]>([]);
  const inherited = ref(false);
  const version = ref<string>();
  const problem = ref("");
  const problemField = ref<string>();
  const dirty = ref(false);
  const saving = ref(false);
  const busy = ref(false);
  const status = computed(() => {
    if (problem.value) return problem.value;
    if (saving.value || dirty.value) return "保存中…";
    return version.value ? "已自动暂存" : "输入后自动暂存";
  });
  let refreshId = 0;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<boolean> | undefined;
  const fileChanges: { file?: File; attachment?: Attachment; removeFile?: string }[] = [];
  const failedFile = ref<string>();

  async function refresh(): Promise<void> {
    const id = ++refreshId;
    const started = list.value.drafts;
    try {
      const next = await api.workspace.list.query();
      if (id !== refreshId) return;
      if (started !== list.value.drafts && next.binding === list.value.binding) return refresh();
      if (next.binding !== list.value.binding) reset();
      list.value = next;
    } catch (error) {
      if (id === refreshId) list.value = { ...list.value, problem: messageOf(error) };
    }
  }

  async function reloadExternal(): Promise<void> {
    await refresh();
    if (busy.value || saving.value || dirty.value || list.value.problem) return;
    if (form.value && version.value) {
      const current = list.value.drafts.find(item => item.id === form.value?.id);
      if (current?.version !== version.value || current?.source?.path !== form.value.source?.path) {
        await open(form.value.id);
      }
    }
  }

  async function enable(): Promise<boolean> {
    await refresh();
    const { binding, sourceId, problem: blocker } = list.value;
    if (blocker) return false;
    if (sourceId) return true;
    const ok = await confirmDanger(
      "请先停用所有设备、脚本和自动化中的旧上传与发布入口。启用后资料仓库将记录新格式，旧版交付可能泄露待办与私有资料。确认已全部停用？",
      "启用收集箱与资料库", "确认并启用");
    if (!ok) return false;
    try {
      list.value = await api.workspace.enable.mutate({ binding, confirmed: true });
      return !!list.value.sourceId;
    } catch (error) {
      list.value = { ...list.value, problem: messageOf(error) };
      return false;
    }
  }

  function reset(): void {
    fileChanges.length = 0;
    failedFile.value = undefined;
    problemField.value = undefined;
    generation++;
    clearTimeout(timer);
    dirty.value = false;
    version.value = undefined;
    form.value = null;
    files.value = [];
    inherited.value = false;
    problem.value = "";
  }

  function start(input: DraftInput): void {
    reset();
    clearFilter();
    form.value = input;
    if (hasDraftContent(input)) schedule();
  }

  async function open(id?: string): Promise<void> {
    reset();
    if (!id) return;
    const key = generation;
    const target = { id, binding: list.value.binding };
    try {
      const { version: v, files: items, inherited: restricted, updated: _updated, ...draft } = await api.workspace.draft.query(target);
      if (key !== generation) return;
      version.value = v;
      files.value = items;
      inherited.value = !!restricted;
      form.value = draft;
    } catch (error) {
      if (key === generation) problem.value = messageOf(error);
    }
  }

  function schedule(): void {
    problemField.value = undefined;
    clearTimeout(timer);
    dirty.value = true;
    problem.value = "";
    timer = setTimeout(() => void flush(), 500);
  }
  watch(form, (item, old) => {
    if (item && item === old) schedule();
  }, { deep: true, flush: "sync" });

  function savedDraft({id,type,title,source,version,updated,body,answer,kind}: Draft) {
    const rows = list.value.drafts.filter(row => row.id !== id);
    rows.push({ id,type,title,source,version,updated,body,answer,kind });
    list.value.drafts = rows.sort((a,b) => b.updated - a.updated);
  }

  async function persist(): Promise<boolean> {
    const item = form.value;
    if (!item) return false;
    const change = fileChanges[0];
    const { attachment, removeFile } = change ?? {};
    dirty.value = false;
    if (!version.value && !attachment && !hasDraftContent(item)) return true;
    try {
      if (attachment && change.file) {
        attachment.base64 = await readData(change.file);
        if (form.value !== item) return false;
        change.file = undefined;
      }
      const saved = await api.workspace.save.mutate({
        binding: list.value.binding, draft: structuredClone(toRaw(item)), version: version.value, attachment, removeFile,
      });
      if (form.value !== item) return false;
      fileChanges.shift();
      failedFile.value = undefined;
      if (fileChanges.length) dirty.value = true;
      version.value = saved.version;
      files.value = saved.files;
      inherited.value = !!saved.inherited;
      problem.value = "";
      savedDraft(saved);
      return true;
    } catch (error) {
      if (form.value === item) {
        failedFile.value = attachment?.path ?? removeFile;
        dirty.value = true;
        problemField.value = errorField(error);
        problem.value = messageOf(error);
      }
      return false;
    }
  }

  // 文件和正文共用同一条写入队列。队列结束时再检查一次，覆盖等待期间的最后一次输入。
  function queue(task: () => Promise<boolean>): Promise<boolean> {
    const key = generation;
    const previous = pending;
    saving.value = true;
    const write = (async () => {
      if (previous) await previous;
      return key === generation && await task();
    })().finally(() => {
      if (pending === write) {
        pending = undefined;
        saving.value = false;
      }
    });
    pending = write;
    return write;
  }

  async function flush(): Promise<boolean> {
    clearTimeout(timer);
    while (pending || dirty.value) {
      if (!await (pending ?? queue(persist))) return false;
    }
    return true;
  }

  function upload(file: File, path: string, purpose: string): Promise<boolean> {
    return queue(() => {
      fileChanges.push({ file, attachment:{ path, purpose, base64:"" } });
      return persistFiles();
    });
  }

  async function persistFiles(): Promise<boolean> {
    while (fileChanges.length) {
      if (!await persist()) return false;
    }
    return true;
  }

  function cancelFile() {
    if (!failedFile.value || saving.value) return;
    fileChanges.shift();
    failedFile.value = undefined;
    problem.value = "";
    return flush();
  }

  async function flushBeforeLeave(): Promise<boolean> {
    if (busy.value) return false;
    if (await flush()) return true;
    return confirmDanger("暂存失败，继续将丢失尚未保存的修改。", "离开收集箱？", "继续");
  }

  async function finish(mode: "archive" | "discard") {
    if (!form.value || busy.value) return;
    busy.value = true;
    try {
      if (!await flush() || !form.value) return;
      if (!version.value) {
        if (mode === "archive") {
          problem.value = "先填写待办内容";
          problemField.value = "title";
          return;
        }
        reset();
        return true;
      }
      const target = { binding: list.value.binding, id: form.value.id, version: version.value };
      const result = mode === "archive"
        ? await api.workspace.archive.mutate(target)
        : await api.workspace.discard.mutate(target);
      reset();
      await refresh();
      return result ?? true;
    } catch (error) {
      problemField.value = errorField(error);
      problem.value = messageOf(error);
      return;
    } finally {
      busy.value = false;
    }
  }

  async function archive() {
    const result = await finish("archive");
    return result === true ? undefined : result;
  }

  return {
    query, filter, filtered, clearFilter, noMatches,
    list, form, files, inherited, version, dirty, busy, saving, status, problem, problemField,
    reset, enable, refresh, reloadExternal, start, open, flush, flushBeforeLeave, upload, archive,
    failedFile, cancelFile,
    removeFile: (path: string) => queue(() => {
      fileChanges.push({ removeFile:path });
      return persistFiles();
    }),
    discard: async () => await finish("discard") === true,
  };
});
