import { resourceSummary, type ResourceDetail, type ResourceFolder, type ResourceRef, type ResourceSummary } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, messageOf } from "../api/index.ts";
import { resourceKey, resourceRef } from "./resourceUtils.ts";

const startReading = () => ({ tab:0, file:"", order:"saved", expanded:new Set<string>(), focusedFolder:null as string | null });

/** FIND-01、RES-09。仅保留本次绑定内的可读摘要和当前正式详情。 */
export const useResourcesStore = defineStore("resources", () => {
  const items = ref<ResourceSummary[]>([]);
  const folders = ref<ResourceFolder[]>([]);
  const detail = ref<ResourceDetail | null>(null);
  const binding = ref("");
  const editing = ref(false);
  const editPreview = ref("");
  const busy = ref(false);
  const problem = ref("");
  const damage = computed(() => {
    const broken = items.value.find(item => item.version === "");
    return broken ? broken.description + " · " + broken.id : "";
  });
  const readProblem = ref("");
  let generation = 0;
  let selection = 0;
  // 只合并正在重读时收到的保存回执，下一轮外部刷新直接使用磁盘结果。
  let pending: { previous:ResourceSummary; row:ResourceSummary }[] | undefined;
  const reading = ref(startReading());
  const positions = new Map<number,{ path:string; top:number; state:ReturnType<typeof startReading> }>();
  let currentPosition: number | undefined;

  /** WS-07 只在同一个历史项和路由下回到原页签、目录、排序和滚动位置。 */
  function visit(position:number,path:string,previousTop:number): number {
    const prior = currentPosition === undefined ? undefined : positions.get(currentPosition);
    if (prior) prior.top = previousTop;
    currentPosition = position;
    const saved = positions.get(position);
    if (saved?.path === path) {
      reading.value = saved.state;
      return saved.top;
    }
    reading.value = startReading();
    if (path) positions.set(position,{path,top:0,state:reading.value});
    else positions.delete(position);
    return 0;
  }

  function lookup(item: ResourceRef): ResourceSummary | undefined {
    return items.value.find(row => resourceKey(row) === resourceKey(item));
  }

  function close(): void {
    selection++;
    detail.value = null;
    editing.value = false;
    editPreview.value = "";
    readProblem.value = "";
  }

  async function refresh(next = binding.value): Promise<void> {
    const key = ++generation;
    if (next !== binding.value) {
      close();
      positions.clear();
      currentPosition = undefined;
      reading.value = startReading();
      items.value = [];
      folders.value = [];
      binding.value = next;
    }
    if (!next) return;
    const saved: NonNullable<typeof pending> = [];
    pending = saved;
    try {
      const [rows, directories] = await Promise.all([
        api.library.list.query({ binding: next }),
        api.library.folders.query({ binding: next }),
      ]);
      if (key !== generation) return;
      for (const {previous,row} of saved) {
        const index = rows.findIndex(r => resourceKey(r) === resourceKey(previous) && r.version === previous.version);
        if (index >= 0) rows[index] = row;
      }
      items.value = rows;
      folders.value = directories;
      problem.value = "";
    } catch (error) {
      if (key === generation) problem.value = messageOf(error);
    } finally {
      if (pending === saved) pending = undefined;
    }
  }

  async function open(item?: ResourceRef): Promise<void> {
    close();
    if (item) await readDetail(item);
  }

  // 同版本的文件原件仍需核对。读取期间保留详情，避免重建正在使用的工具窗口。
  async function readDetail(item: ResourceRef): Promise<void> {
    const key = ++selection;
    try {
      const data = await api.library.detail.query({ binding: binding.value, ref: resourceRef(item) });
      if (key === selection && !editing.value) detail.value = data;
    } catch (error) {
      if (key === selection && !editing.value) {
        close();
        readProblem.value = messageOf(error, "资料已变化，请重新定位");
      }
    }
  }

  function accept(item: ResourceDetail): void {
    selection++;
    detail.value = item;
    editing.value = false;
    readProblem.value = "";
  }

  function applyCard(source:string, previous:ResourceDetail, next:ResourceDetail, finished:boolean): boolean {
    const key = resourceKey(previous);
    if (source !== binding.value || detail.value?.version !== previous.version || resourceKey(detail.value) !== key) return false;
    const row = resourceSummary(next);
    const index = items.value.findIndex(entry => resourceKey(entry) === key);
    if (index >= 0) items.value[index] = row;
    pending?.push({previous,row});
    if (finished) accept(next);
    else detail.value = next;
    return true;
  }

  function current(item: ResourceSummary) {
    return { binding: binding.value, ref: resourceRef(item), version: item.version };
  }

  async function reloadExternal(next = binding.value): Promise<void> {
    await refresh(next);
    const item = detail.value;
    if (item && !editing.value && !busy.value && !problem.value && (item.draft?.tool?.kind === "file" || lookup(item)?.version !== item.version)) {
      await readDetail(item);
    }
  }

  return { items, folders, binding, detail, editing, editPreview, busy, problem, damage, readProblem, lookup, close, refresh, open, accept, applyCard, current, reloadExternal, reading, visit };
});
