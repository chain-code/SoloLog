import type {
  AiConversationSummary,
  AiConversationView,
  AiScope,
  AiStatus,
  AiStreamEvent,
  AiTurn,
  AiUsage,
  AssistAction,
  ErrorCode,
} from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { api, errorCode, messageOf } from "../api/index.ts";
import { useDocStore } from "./doc.ts";
import { useJobsStore } from "./jobs.ts";

/** A-9：设置里打开了「AI 不读取私有文章」、当前文章是私有的时，AI 入口不可用的原因 */
export const PRIVATE_BLOCKED_REASON = "设置里打开了「AI 不读取私有文章」，这篇是私有的";

/** 正在回答的一轮：问题、已经收到的文字；出错时带原因（可以重试） */
interface PendingTurn {
  streamId: string | null;
  question: string;
  scope: AiScope;
  docPath?: string;
  text: string;
  error: { code: ErrorCode | undefined; message: string } | null;
  /** 还没拿到流 ID 就点了停止：拿到以后马上停 */
  stopRequested?: boolean;
}

/** 写作辅助的结果（A-4） */
export interface AssistOutcome {
  text: string;
  usage: AiUsage;
  model: string;
}

interface AssistWaiter {
  resolve: (outcome: AssistOutcome) => void;
  reject: (error: Error & { code?: ErrorCode }) => void;
}

/**
 * AI 助手（A-2、A-3、A-6、A-10、A-11）：主进程推来的流事件（ai.onEvent）按流 ID 分给问答和写作辅助；
 * 当前对话（还没问过就是新对话）、对话列表、正在回答的一轮都收在这里。
 */
export const useAssistantStore = defineStore("assistant", () => {
  const status = ref<AiStatus | null>(null);
  const conversations = ref<AiConversationSummary[]>([]);
  const conversation = ref<AiConversationView | null>(null);
  const scope = ref<AiScope>("vault");
  const pending = ref<PendingTurn | null>(null);
  const assistWaiters = new Map<string, AssistWaiter>();

  const busy = computed(() => pending.value !== null && pending.value.error === null);
  const docs = useDocStore();
  /** A-9：打开了「AI 不读取私有文章」、当前文章是私有的：「当前文章」范围、写作辅助、整理建议不可用 */
  const privateDocBlocked = computed(() => Boolean(status.value?.excludePrivate && docs.doc?.props.private));

  /** 语义搜索、混合检索不能用的原因（S-7、A-8）；能用是 null */
  const semanticBlocker = computed<string | null>(() => {
    const current = status.value;
    if (!current) {
      return "AI 的状态还没读到";
    }
    if (current.semanticReady) {
      return null;
    }
    if (current.secretsUnavailable) {
      return current.secretsUnavailable;
    }
    if (!current.keys.voyage) {
      return "先在设置的「AI」页填向量服务的密钥";
    }
    if (current.vectorModelChanged) {
      return "向量模型换了，要重新生成向量（「更多」菜单 › 生成向量）";
    }
    return "先生成向量（「更多」菜单 › 生成向量）";
  });

  // 生成向量的任务结束了（成功、失败、取消）：向量的片段数、语义搜索能不能用都可能变了
  const jobs = useJobsStore();
  watch(
    () => {
      const job = jobs.latestOf("embed");
      return job && job.status !== "running" ? `${job.id}:${job.status}` : "";
    },
    (finished) => {
      if (finished) {
        void refreshStatus();
      }
    },
  );
  const turns = computed<AiTurn[]>(() => conversation.value?.turns ?? []);

  function applyEvent(event: AiStreamEvent): void {
    const waiter = assistWaiters.get(event.streamId);
    if (waiter) {
      if (event.type === "done" && event.result.kind === "assist") {
        assistWaiters.delete(event.streamId);
        waiter.resolve({ text: event.result.text, usage: event.result.usage, model: event.result.model });
      } else if (event.type === "error") {
        assistWaiters.delete(event.streamId);
        waiter.reject(Object.assign(new Error(event.message), { code: event.code }));
      }
      return;
    }
    const turn = pending.value;
    if (!turn || turn.streamId !== event.streamId) {
      return;
    }
    if (event.type === "delta") {
      turn.text += event.text;
    } else if (event.type === "done" && event.result.kind === "ask") {
      const { conversationId, turn: done } = event.result;
      if (conversation.value?.id === conversationId) {
        conversation.value.turns.push(done);
        conversation.value.updatedAt = done.at;
      } else {
        conversation.value = { id: conversationId, title: done.question, createdAt: done.at, updatedAt: done.at, turns: [done] };
      }
      pending.value = null;
      pendingConversationId.value = null;
      void loadConversations();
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

  async function refreshStatus(): Promise<void> {
    try {
      status.value = await api.ai.status.query();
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

  /** 问一个问题（A-2）；出错（没填密钥等）时这一轮显示原因，可以重试 */
  async function ask(question: string, docPath: string | null): Promise<void> {
    const text = question.trim();
    if (!text || busy.value) {
      return;
    }
    const turnScope = scope.value;
    pending.value = { streamId: null, question: text, scope: turnScope, ...(docPath ? { docPath } : {}), text: "", error: null };
    // 读回来的是响应式的代理：之后拿它比「还是不是这一轮」，改它的字段界面才会跟着变
    const turn = pending.value;
    // 「当前文章」：编辑器里有没保存的修改时按眼前的正文问
    const docText = turnScope === "doc" && docPath && docs.doc?.path === docPath && docs.dirty ? docs.currentBody() : undefined;
    try {
      const started = await api.ai.ask.mutate({
        question: text,
        scope: turnScope,
        ...(conversation.value ? { conversationId: conversation.value.id } : pendingConversationId.value ? { conversationId: pendingConversationId.value } : {}),
        ...(turnScope === "doc" && docPath ? { docPath } : {}),
        ...(docText !== undefined ? { docText } : {}),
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
    scope.value = turn.scope;
    const question = turn.question;
    pending.value = null;
    await ask(question, turn.docPath ?? null);
  }

  function dismissError(): void {
    if (pending.value?.error) {
      pending.value = null;
    }
  }

  /**
   * 换了内容仓库（C-1）：对话、向量都是按仓库分开存的。停掉正在回答的，回到新对话，重读对话列表和状态。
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

  /** 写作辅助（A-4）：开始一次，等它完成；返回流 ID（用来停止）和结果的 Promise */
  async function assist(input: {
    action: AssistAction;
    docPath: string;
    selection: string;
    before: string;
    after: string;
    instruction?: string;
    docText?: string;
  }): Promise<{ streamId: string; result: Promise<AssistOutcome> }> {
    const { streamId } = await api.ai.assist.mutate(input);
    const result = new Promise<AssistOutcome>((resolve, reject) => assistWaiters.set(streamId, { resolve, reject }));
    return { streamId, result };
  }

  async function stopAssist(streamId: string): Promise<void> {
    await api.ai.stop.mutate({ streamId }).catch(() => undefined);
  }

  return {
    status,
    semanticBlocker,
    privateDocBlocked,
    conversations,
    conversation,
    scope,
    pending,
    busy,
    turns,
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
    assist,
    stopAssist,
    pendingConversationId,
  };
});
