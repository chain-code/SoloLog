import {
  AI_TOOL_INFO,
  type AiActivity,
  type AiConversationSummary,
  type AiConversationView,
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
import { computed, ref } from "vue";
import { api, errorCode, messageOf } from "../api/index.ts";
import { useDocStore } from "./doc.ts";

/** 划词的「问 AI」「AI 搜索」交给主进程的那段：选中的文字、前后文、文章标题（A-4） */
export type QuoteInput = NonNullable<CommandInput<"ai.ask">["quote"]>;
/** 提问时正在看的文章（A-2）：路径（首页是空串）和标题 */
type AskDoc = NonNullable<CommandInput<"ai.ask">["doc"]>;

/** 正在回答的一轮：问题、已经收到的文字；出错时带原因（可以重试） */
interface PendingTurn {
  streamId: string | null;
  question: string;
  mode: AiMode;
  /** 提问时正在看的文章（重试时照样交这一篇）；没打开文章是 null */
  doc: AskDoc | null;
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

  const busy = computed(() => pending.value !== null && pending.value.error === null);
  const docs = useDocStore();
  const turns = computed<AiTurn[]>(() => conversation.value?.turns ?? []);
  /** 设置里选的工具的名字（A-2：输入框下面写着用的是哪个） */
  const toolName = computed(() => (status.value ? AI_TOOL_INFO[status.value.tool].name : ""));
  /** 选的工具没找到时的原因（A-4：划词菜单的三个 AI 项灰着，鼠标移上去说原因）；还不知道时是 null */
  const toolProblem = computed<string | null>(() => {
    const current = status.value;
    if (!current || current.tools.find((tool) => tool.tool === current.tool)?.path) {
      return null;
    }
    const { name, command } = AI_TOOL_INFO[current.tool];
    return `没找到 ${name} 的命令 ${command}：装好、登录以后，在设置的「AI」页点「测试」`;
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
    pending.value = null;
    pendingConversationId.value = null;
  }

  function newConversation(): void {
    if (busy.value) {
      return;
    }
    conversation.value = null;
    pending.value = null;
    pendingConversationId.value = null;
  }

  async function remove(id: string): Promise<void> {
    await api.ai.deleteConversation.mutate({ id });
    if (conversation.value?.id === id) {
      conversation.value = null;
      pending.value = null;
    }
    await loadConversations();
  }

  /**
   * 问一个问题（A-2）；划词的「问 AI」带上 quote，AI 搜索是 mode: search（没有问题，A-4）。交给 AI 的还有正在看的文章
   * （doc 不给就取现在打开的；重试时给原来的），读不读、查不查知识库由 AI 定。提问前先把正在看的文章存好，
   * AI 读到的就是眼前的正文；存不进去也照样问。都接着当前对话新开一轮；出错（没找到工具、没登录等）时这一轮显示原因，可以重试
   */
  async function ask(question: string, extra: { quote?: QuoteInput; mode?: AiMode; doc?: AskDoc | null } = {}): Promise<void> {
    const text = question.trim();
    const mode = extra.mode ?? "ask";
    // 交给主进程的是普通对象（传进来的可能是响应式的代理，IPC 克隆不了）
    const quote = extra.quote ? { text: extra.quote.text, before: extra.quote.before, after: extra.quote.after, title: extra.quote.title } : undefined;
    if ((mode === "ask" && !text) || (mode === "search" && !quote) || busy.value) {
      return;
    }
    const opened = docs.doc;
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
    try {
      // 存不进去（保存失败、有冲突没处理）也照样问，AI 读到的是文件里的（A-2）
      await docs.saveNow();
      const started = await api.ai.ask.mutate({
        question: text,
        mode,
        ...(conversation.value ? { conversationId: conversation.value.id } : pendingConversationId.value ? { conversationId: pendingConversationId.value } : {}),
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
      if (!conversation.value && started.conversationId && current === turn) {
        pendingConversationId.value = started.conversationId;
      }
    } catch (error) {
      if (pending.value === turn) {
        turn.error = { code: errorCode(error), message: messageOf(error, "提问失败") };
      }
    }
  }

  /** 新对话第一轮出错时，主进程已经给了对话 ID（还没存盘）：重试、接着问都用它 */
  const pendingConversationId = ref<string | null>(null);

  async function retry(): Promise<void> {
    const turn = pending.value;
    if (!turn?.error) {
      return;
    }
    pending.value = null;
    await ask(turn.question, { mode: turn.mode, doc: turn.doc, ...(turn.quoteInput ? { quote: turn.quoteInput } : {}) });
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
    pendingConversationId,
  };
});
