import {
  AI_TOOL_INFO,
  aiModel,
  type AiActivity,
  type AiMaterials,
  type DraftInput,
  type AiConversationSummary,
  type AiConversationView,
  type AiEffort,
  type AiMode,
  type AiQuote,
  type AiStatus,
  type AiStreamEvent,
  type AiTool,
  type AiTurn,
  type AiUsage,
  type CommandInput,
  type ErrorCode,
} from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, reactive, ref, watch, toRaw, type Ref } from "vue";
import { useAssistantMaterials } from "./assistantMaterials.ts";
import { api, errorCode, messageOf } from "../api/index.ts";
import { useDocStore } from "./doc.ts";
import { useVaultStore } from "./vault.ts";

/** 划词的「问 AI」「AI 搜索」交给主进程的那段：选中的文字、前后文、文章标题（A-4） */
export type QuoteInput = NonNullable<CommandInput<"ai.ask">["quote"]>;
/** A-2 提问时正在看的文章或目录页。 */
type AskDoc = NonNullable<CommandInput<"ai.ask">["doc"]>;

/** 正在回答的一轮：问题、已经收到的文字；出错时带原因（可以重试） */
interface PendingTurn {
  streamId: string | null;
  question: string;
  mode: AiMode;
  /** 提问时正在看的文章（重试时照样交这一篇）；没打开文章是 null */
  doc: AskDoc | null;
  materials?:AiMaterials;
  /** 划词引用的那段（显示用的是 quote，重试时把整个 quoteInput 再交一次） */
  quote?: AiQuote;
  quoteInput?: QuoteInput;
  text: string;
  /** 正在做什么：答完之前最下面那行（A-2） */
  activity: AiActivity;
  error: { code: ErrorCode | undefined; message: string } | null;
  /** 还没拿到流 ID 就点了停止：拿到以后马上停 */
  stopRequested?: boolean;
}

/** 划词的翻译（A-4）：在选区下方的小窗里流式显示，不进对话 */
export interface Translation {
  streamId: string | null;
  text: string;
  /** 完成了：哪个工具译的、用量 */
  result: { tool: AiTool; usage: AiUsage | null } | null;
  error: string | null;
  stopRequested?: boolean;
}

/** AI-03 右栏和项目共用已选模型的档位。清单刷新只剔除失效项，偏好改变则重置全部对话。 */
function useEffortLevels(status: Ref<AiStatus | null>, efforts: Map<string, AiEffort>) {
  const vault = useVaultStore();
  const ai = computed(() => vault.view?.settings.ai);
  const levels = computed(() => {
    const selected = ai.value && aiModel(status.value, ai.value.tool, ai.value.model);
    return selected ? selected.efforts : [];
  });
  watch(status, () => {
    for (const [id, level] of efforts) {
      if (!levels.value.includes(level)) efforts.delete(id);
    }
  }, { flush: "sync" });
  watch([() => ai.value?.tool, () => ai.value?.model, () => ai.value?.effort], () => efforts.clear(), { flush: "sync" });
  return levels;
}

/**
 * AI 助手（A-2～A-4、A-6、A-10、A-11）：主进程推来的流事件（ai.onEvent）按流 ID 对上正在回答的一轮或翻译；
 * 当前对话（还没问过就是新对话）、对话列表、正在回答的一轮、AI 工具的状态（A-1）都收在这里。
 */
export const useAssistantStore = defineStore("assistant", () => {
  const status = ref<AiStatus | null>(null);
  const conversations = ref<AiConversationSummary[]>([]);
  const conversation = ref<AiConversationView | null>(null);
  const pending = ref<PendingTurn | null>(null);
  const translation = ref<Translation | null>(null);

  const attachments = useAssistantMaterials();
  const extraction = ref<DraftInput | null>(null);
  const busy = computed(() => attachments.saving || (pending.value !== null && pending.value.error === null));
  const docs = useDocStore();
  const turns = computed<AiTurn[]>(() => conversation.value?.turns ?? []);
  /** 新对话首轮出错时，重试、接着问都用主进程已经给的对话 ID */
  const pendingConversationId = ref<string | null>(null);
  const conversationId = computed(() => conversation.value?.id ?? pendingConversationId.value);
  /** AI-03 尚未分配编号的新对话用空串，临时选择不写回设置。 */
  const efforts = reactive(new Map<string, AiEffort>());
  const effort = computed<AiEffort | "">({
    get: () => efforts.get(conversationId.value ?? "") ?? "",
    set(value) {
      const key = conversationId.value ?? "";
      if (value) efforts.set(key, value);
      else efforts.delete(key);
    },
  });
  const levels = useEffortLevels(status, efforts);
  /** 设置里选的工具的名字（A-2：输入框下面写着用的是哪个） */
  const toolName = computed(() => (status.value ? AI_TOOL_INFO[status.value.tool].name : ""));
  /** 选的工具没找到时的原因（A-4：划词菜单的三个 AI 项灰着，鼠标移上去说原因）；还不知道时是 null */
  const toolProblem = computed<string | null>(() => {
    const current = status.value;
    if (!current || current.tools.find((tool) => tool.tool === current.tool)?.path) {
      return null;
    }
    const { name, command } = AI_TOOL_INFO[current.tool];
    return `没找到 ${name} 的命令 ${command}：装好、登录以后，在设置的「AI 助手」页点「测试」`;
  });

  function applyEvent(event: AiStreamEvent): void {
    const translating = translation.value;
    if (translating && translating.streamId === event.streamId) {
      if (event.type === "delta") {
        translating.text += event.text;
      } else if (event.type === "done" && event.result.kind === "translate") {
        translating.text = event.result.text;
        translating.result = { tool: event.result.tool, usage: event.result.usage };
        translating.streamId = null;
      } else if (event.type === "error") {
        translating.error = event.code === "cancelled" ? null : event.message;
        translating.streamId = null;
      }
      return;
    }
    const turn = pending.value;
    if (!turn || turn.streamId !== event.streamId) {
      return;
    }
    if (event.type === "delta") {
      turn.text += event.text;
    } else if (event.type === "activity") {
      turn.activity = event.activity;
    } else if (event.type === "done" && event.result.kind === "ask") {
      const { conversationId, turn: done } = event.result;
      if (conversation.value?.id === conversationId) {
        conversation.value.turns.push(done);
        conversation.value.updatedAt = done.at;
      } else {
        const title = done.question || `AI 搜索：${done.quote?.text ?? ""}`;
        conversation.value = { id: conversationId, title, createdAt: done.at, updatedAt: done.at, turns: [done] };
      }
      if (event.result.change && !turn.stopRequested) void attachments.commit(done.id,event.result.change);
      if (event.result.review && !turn.stopRequested) attachments.reviews.set(done.id,event.result.review);
      pending.value = null;
      pendingConversationId.value = null;
      void loadConversations();
    } else if (event.type === "error" && event.code === "cancelled") {
      // 一个字还没生成就停止的：这一轮不记（A-2），不当出错
      pending.value = null;
    } else if (event.type === "error") {
      turn.error = { code: event.code, message: event.message };
      turn.streamId = null;
    }
  }

  /** 订阅主进程推来的事件；返回取消订阅的函数 */
  function connect(): () => void {
    const subscription = api.ai.onEvent.subscribe(undefined, { onData: (event) => applyEvent(event as AiStreamEvent) });
    void refreshStatus();
    void loadConversations();
    return () => subscription.unsubscribe();
  }

  /** refresh：重新找一遍三个工具的命令（打开设置的「AI」页时，A-1） */
  async function refreshStatus(refresh = false): Promise<void> {
    try {
      status.value = await api.ai.status.query({ refresh });
    } catch {
      status.value = null;
    }
  }

  async function loadConversations(): Promise<void> {
    try {
      conversations.value = await api.ai.conversations.query();
    } catch {
      conversations.value = [];
    }
  }

  async function open(id: string): Promise<void> {
    if (busy.value) {
      return;
    }
    conversation.value = await api.ai.conversation.query({ id });
    attachments.clear();
    efforts.delete("");
    pending.value = null;
    pendingConversationId.value = null;
  }

  function newConversation(): void {
    if (busy.value) {
      return;
    }
    efforts.delete("");
    attachments.clear();
    conversation.value = null;
    pending.value = null;
    pendingConversationId.value = null;
  }

  async function remove(id: string): Promise<void> {
    await api.ai.deleteConversation.mutate({ id });
    efforts.delete(id);
    if (conversation.value?.id === id) {
      attachments.clear();
      conversation.value = null;
      pending.value = null;
    }
    await loadConversations();
  }

  /** AI-01 只带本轮明确选中的资料，划词沿用原文上下文。失败时保留问题供重试。 */
  async function ask(question: string, extra: { quote?: QuoteInput; mode?: AiMode; doc?: AskDoc | null; materials?:AiMaterials } = {}): Promise<boolean> {
    const text = question.trim();
    const mode = extra.mode ?? "ask";
    // 交给主进程的是普通对象（传进来的可能是响应式的代理，IPC 克隆不了）
    const quote = extra.quote ? { text: extra.quote.text, before: extra.quote.before, after: extra.quote.after, title: extra.quote.title } : undefined;
    if ((mode === "ask" && !text) || (mode === "search" && !quote) || busy.value) {
      return false;
    }
    const opened = quote ? docs.doc : null;
    const doc = extra.doc !== undefined ? extra.doc : opened ? { path: opened.path, title: opened.title } : null;
    pending.value = {
      streamId: null,
      question: text,
      mode,
      doc: doc ? { path: doc.path, title: doc.title } : null,
      ...(quote ? { quote: { text: quote.text, title: quote.title }, quoteInput: quote } : {}),
      text: "",
      activity: { kind: "thinking" },
      error: null,
    };
    // 读回来的是响应式的代理：之后拿它比「还是不是这一轮」，改它的字段界面才会跟着变
    const turn = pending.value;
    const selected = effort.value;
    try {
      const materials = extra.materials ? structuredClone(toRaw(extra.materials)) : await attachments.prepare(text,!!quote);
      if (turn.stopRequested || turn !== pending.value) {
        if (turn === pending.value) pending.value = null;
        return false;
      }
      turn.materials = materials;
      const started = await api.ai.ask.mutate({
        question: text,
        mode,
        ...(materials ? { materials } : {}),
        ...(conversationId.value ? { conversationId: conversationId.value } : {}),
        ...(selected ? { effort: selected } : {}),
        ...(doc ? { doc: { path: doc.path, title: doc.title } } : {}),
        ...(quote ? { quote } : {}),
      });
      const current = pending.value;
      if (current === turn) {
        current.streamId = started.streamId;
      }
      // 等流 ID 的时候点了停止，或者这一轮已经不在了（换了仓库、新对话）：马上停，不让它在后台接着跑
      if (current !== turn || turn.stopRequested) {
        void api.ai.stop.mutate({ streamId: started.streamId }).catch(() => undefined);
      }
      if (!conversationId.value && started.conversationId && current === turn) {
        if (effort.value) efforts.set(started.conversationId, effort.value);
        efforts.delete("");
        pendingConversationId.value = started.conversationId;
      }
      if (materials?.target) attachments.target = undefined;
      return true;
    } catch (error) {
      if (pending.value === turn) {
        turn.error = { code: errorCode(error), message: messageOf(error, "提问失败") };
      }
      return false;
    }
  }

  async function retry(): Promise<void> {
    const turn = pending.value;
    if (!turn?.error) {
      return;
    }
    pending.value = null;
    await ask(turn.question, { mode: turn.mode, doc: turn.doc, materials:turn.materials, ...(turn.quoteInput ? { quote: turn.quoteInput } : {}) });
  }

  function dismissError(): void {
    if (pending.value?.error) {
      pending.value = null;
    }
  }

  /**
   * 换了内容仓库（C-1）：对话是按仓库分开存的。停掉正在回答的，回到新对话，重读对话列表和状态。
   */
  async function switchVault(): Promise<void> {
    await stop();
    attachments.clear();
    attachments.outcomes.clear();
    attachments.reviews.clear();
    extraction.value = null;
    efforts.clear();
    conversation.value = null;
    pending.value = null;
    pendingConversationId.value = null;
    await Promise.all([loadConversations(), refreshStatus()]);
  }

  async function stop(): Promise<void> {
    const turn = pending.value;
    if (!turn) {
      return;
    }
    if (!turn.streamId) {
      // 还没拿到流 ID：记下，拿到以后马上停（ask 里）
      turn.stopRequested = true;
      return;
    }
    turn.stopRequested = true;
    await api.ai.stop.mutate({ streamId: turn.streamId }).catch(() => undefined);
  }

  /** 翻译选中的文字（A-4）：结果流进划词菜单的小窗；上一次还在译的先停掉 */
  async function translate(text: string): Promise<void> {
    closeTranslation();
    translation.value = { streamId: null, text: "", result: null, error: null };
    const current = translation.value;
    try {
      const started = await api.ai.translate.mutate({ text });
      if (translation.value === current && !current.stopRequested) {
        current.streamId = started.streamId;
      } else {
        void api.ai.stop.mutate({ streamId: started.streamId }).catch(() => undefined);
      }
    } catch (error) {
      if (translation.value === current) {
        current.error = messageOf(error, "翻译失败");
      }
    }
  }

  /** 小窗关了：还在译的停掉，结果不要了 */
  function closeTranslation(): void {
    const current = translation.value;
    if (!current) {
      return;
    }
    if (current.streamId) {
      void api.ai.stop.mutate({ streamId: current.streamId }).catch(() => undefined);
    } else {
      current.stopRequested = true;
    }
    translation.value = null;
  }

  return {
    status,
    conversations,
    conversation,
    pending,
    translation,
    busy,
    turns,
    effort,
    levels,
    toolName,
    toolProblem,
    connect,
    refreshStatus,
    loadConversations,
    open,
    newConversation,
    remove,
    ask,
    retry,
    dismissError,
    stop,
    switchVault,
    translate,
    closeTranslation,
    extraction,
  };
});
