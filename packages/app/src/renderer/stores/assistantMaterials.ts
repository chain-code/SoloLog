import type { AiChange, AiMaterials, AiRef, AiReference, AiReview, AiTarget, ResourceSummary } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, reactive, ref, watch } from "vue";
import { api, errorCode, messageOf } from "../api/index.ts";
import { useDocStore } from "./doc.ts";
import { useResourcesStore } from "./resources.ts";
import { useWorkspaceStore } from "./workspace.ts";

export function reference({type,id,title,version}:ResourceSummary):AiReference {
  return { type,id,title,version };
}

interface Outcome {
  change:AiChange;
  status:string;
  undo:boolean;
  error:boolean;
}

/** 仅在当前设备保留引用选择和撤销凭据。选中资料不会自动指定修改目标。 */
export const useAssistantMaterials = defineStore("assistant-materials",() => {
  const docs = useDocStore();
  const catalog = useResourcesStore();
  const inbox = useWorkspaceStore();
  const picked = ref<AiReference[]>([]);
  const includeCurrent = ref(false);
  const target = ref<(AiTarget & { title:string })>();
  const outcomes = reactive(new Map<string,Outcome>());
  const reviews = reactive(new Map<string,AiReview>());
  const saving = ref(false);

  const current = computed(():AiReference | undefined => {
    const doc = docs.doc;
    if (doc) {
      const id = catalog.items.find(item => item.type === "article" && item.path === doc.path)?.id ?? "path:" + doc.path;
      return { type:"article",id,title:doc.title,version:doc.version };
    }
    if (inbox.form) return { type:"draft",id:inbox.form.id,title:inbox.form.title || "未命名待办",version:inbox.version ?? "" };
    return catalog.detail ? reference(catalog.detail) : undefined;
  });
  const key = computed(() => current.value && current.value.type + ":" + current.value.id);

  function clear():void {
    includeCurrent.value = false;
    picked.value = [];
    target.value = undefined;
  }
  watch(key,clear,{ flush:"sync" });
  watch(() => catalog.binding,() => { clear(); outcomes.clear(); reviews.clear(); },{ flush:"sync" });

  function snapshot(item:AiReference):AiRef {
    const { type,id,version } = item;
    if (catalog.editing && catalog.detail?.id === id) {
      if (!catalog.editPreview) throw new Error("当前编辑内容尚未就绪，请稍后重试");
      return { type,id,version,preview:catalog.editPreview };
    }
    return { type,id,version };
  }

  async function saveCurrent(source:AiReference):Promise<string> {
    if (source.type === "article") {
      const text = docs.currentBody();
      await docs.saveNow();
      if (!docs.doc || docs.dirty || docs.currentBody() !== text || ["failed","conflict","saving"].includes(docs.status)) {
        throw new Error("当前文章未保存或有冲突，请核对后重新发送");
      }
      return docs.doc.version;
    }
    if (source.type !== "draft") return source.version;
    if (!await inbox.flush() || !inbox.version) throw new Error(inbox.problem || "待办暂存失败或为空，未发送");
    return inbox.version;
  }

  async function prepare(question:string,quote:boolean):Promise<AiMaterials | undefined> {
    const source = current.value;
    const binding = catalog.binding;
    const page = key.value;
    if (quote) {
      if (source?.type === "article") await saveCurrent(source);
      return;
    }
    const named = /《[^《》\n]+》/.test(question);
    // 标题指向正式资料。同名时留给宿主消歧，不能自动取当前页或未归档草稿。
    const namedHere = source && source.type !== "draft" && question.includes("《" + source.title + "》")
      && catalog.items.filter(item => item.title === source.title).length === 1;
    const attach = source && (includeCurrent.value || namedHere);
    const refs = picked.value.map(snapshot);
    const chosen = target.value;
    const item = chosen && { type:chosen.type,id:chosen.id,version:chosen.version,field:chosen.field };
    if (!attach && !refs.length && !item && !named) return;
    if (item && catalog.editing && item.id === catalog.detail?.id) throw new Error("请先保存或取消目标资料的手动编辑");
    if (source && (attach || item?.id === source.id)) {
      const active = snapshot(source);
      active.version = await saveCurrent(source);
      if (attach) refs.unshift(active);
      if (item && item.id === active.id && item.version === source.version) item.version = active.version;
    }
    if (binding !== catalog.binding || page !== key.value) throw new Error("当前资料已切换，请重新核对引用");
    return { binding,refs,...(item ? { target:item } : {}) };
  }

  function modifying(change:AiChange):boolean {
    return change.type === "article" ? docs.doc?.path === change.path && (docs.dirty || docs.status === "saving" || docs.status === "conflict")
      : catalog.detail?.id === change.id && catalog.editing;
  }

  async function refresh(change:AiChange):Promise<void> {
    if (change.type === "article" && docs.doc?.path === change.path) {
      const doc = await api.doc.read.query({ path:change.path });
      if (docs.doc?.path === change.path && !modifying(change)) docs.replaceFromDisk(doc);
    }
    await catalog.reloadExternal();
  }

  async function commit(id:string,change:AiChange,undo = false):Promise<void> {
    if (saving.value) return;
    saving.value = true;
    const binding = catalog.binding;
    outcomes.set(id,{ change,status:undo ? "正在撤销…" : "正在保存…",undo:false,error:false });
    try {
      if (modifying(change)) {
        outcomes.set(id,{ change,status:"目标仍有手动编辑，未覆盖。请先核对本地版本",undo,error:true });
        return;
      }
      const saved = await (undo ? api.ai.undo : api.ai.applyEdit).mutate({ token:change.token });
      if (binding !== catalog.binding) return;
      const status = undo ? "已撤销修改" : "已保存修改";
      outcomes.set(id,{ change:saved,status,undo:!undo,error:false });
      try {
        await refresh(saved);
      } catch (error) {
        if (binding !== catalog.binding) return;
        outcomes.set(id,{ change:saved,status:status + "，刷新失败。" + messageOf(error),undo:!undo,error:true });
      }
    } catch (failure) {
      if (binding !== catalog.binding) return;
      outcomes.set(id,{ change,status:messageOf(failure),undo:undo && errorCode(failure) === "busy",error:true });
    } finally {
      saving.value = false;
    }
  }

  return { current,includeCurrent,picked,target,clear,prepare,commit,saving,outcomes,reviews };
});
