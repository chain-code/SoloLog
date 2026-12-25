import { errorMessage, type ResourceSummary, type ResourceType } from "@sololog/core/contract";
import { reactive, ref, shallowRef } from "vue";
import { inFolder } from "../stores/resourceUtils.ts";

type Row = ResourceSummary;
export type Refresh =
  | { scope:"one"; id:string }
  | { scope:"folder"; folder:string }
  | { scope:"retry"; ids:string[] }
  | { scope:"all" | "missing" };
export interface Progress { done:number; stopped:boolean; title:string; failures:{ id:string; message:string }[] }

export const dragging = shallowRef<Row>();
export const menu = shallowRef<{ item:Row; x:number; y:number }>();
export const moveRequest = shallowRef<{ item:Row; folder:string }>();
export const requested = shallowRef<Refresh>();
export const refreshing = ref(false);
export const checkedState = reactive(new Map<string,"ok"|"error">());
export const movedId = ref("");

export function resourceMenu(event:Pick<MouseEvent,"clientX"|"clientY">, item:Row) {
  menu.value = {item,x:event.clientX,y:event.clientY};
}
export function dragResource(event:DragEvent,item:Row) {
  menu.value = undefined;
  dragging.value = item;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain",item.title);
  }
}
export function endResourceDrag() {
  dragging.value = undefined;
}

export function refreshItems(items:Row[], type:ResourceType, scope:Refresh) {
  const rows = items.filter(item => item.type === type);
  switch (scope.scope) {
    case "all": return rows;
    case "folder": return rows.filter(item => inFolder(item.folder,scope.folder));
    case "one": return rows.filter(item => item.id===scope.id);
    case "retry": return rows.filter(item => scope.ids.includes(item.id));
    case "missing": return rows.filter(item => item.bookmark && item.bookmark.kind !== "link" && !item.bookmark.fetchedAt);
  }
}

export async function refreshBatch(items:Row[],state:Progress,run:(row:Row)=>Promise<void>) {
  for (const item of items) {
    if (state.stopped) break;
    state.title = item.title;
    try {
      await run(item);
    } catch (error) {
      state.failures.push({id:item.id,message:errorMessage(error)});
    }
    state.done++;
  }
}