import path from "node:path";
import type {
  BetaContentBlockParam,
  BetaMessage,
  BetaMessageParam,
  BetaMessageStreamParams,
  BetaRequestDocumentBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import {
  ASSIST_NAMES,
  type AiConversationSummary,
  type AiConversationView,
  type AiScope,
  type AiStatus,
  type AiStreamEvent,
  type AiStreamStart,
  type AssistAction,
  INSERT_ACTIONS,
  type OrganizeSuggestion,
  type SecretName,
  type SecretTestResult,
} from "../contract/ai.ts";
import { AppError, errorMessage, isAppError } from "../contract/errors.ts";
import type { JobContext, JobOutcome } from "../jobs/runner.ts";
import type { SemanticHit } from "../contract/search.ts";
import type { Settings } from "../contract/settings.ts";
import type { Doc, TreeNode } from "../contract/vault.ts";
import { type Chunk, chunkDoc } from "../index/chunk.ts";
import type { SearchIndex } from "../index/service.ts";
import { type VectorEntry, VectorStore } from "../index/vectors.ts";
import type { Logger } from "../logger.ts";
import type { SecretStore } from "../settings/secrets.ts";
import { vaultId } from "../settings/state.ts";
import { sha256Hex } from "../util/hash.ts";
import type { NewDocContent } from "../vault/docs.ts";
import { aiErrorOf, anthropicApi, EFFORT, FALLBACK_BETA, type ModelApi, refusalError, runStream, textOf, usageOf } from "./client.ts";
import {
  assistantContentForHistory,
  type ConversationFile,
  conversationMarkdown,
  conversationView,
  ConversationStore,
  newId,
  type StoredDocument,
  type StoredTurn,
  titleOf,
  turnView,
} from "./conversations.ts";
import { type Embedder, embedAll, embedBatches, embedErrorOf, embedText, voyageEmbedder } from "./embed.ts";
import { ASK_SYSTEM, ASSIST_INSTRUCTIONS, ASSIST_SYSTEM, ORGANIZE_SYSTEM } from "./prompts.ts";
import { retrieveChunks, semanticSearch, type SemanticSearch } from "./retrieve.ts";

/** max_tokens（docs/architecture.md 7.1 节）：思考也算在里面 */
const MAX_TOKENS = { ask: 64_000, assist: 32_000, organize: 16_000 } as const;
/** 写作辅助交给模型的前后文（7.3 节） */
const CONTEXT_CHARS = 1_500;
/** 整理建议：已有的标签最多给这么多个，正文最多这么多字 */
const ORGANIZE_TAGS = 200;
const ORGANIZE_BODY_CHARS = 60_000;
/** document 块的标题太长会被拒绝：截到这么长 */
const DOCUMENT_TITLE_CHARS = 200;
/** 文章保存、被外部改动后，等这么久没有新的改动再在后台补向量（A-8） */
const EMBED_UPDATE_DELAY_MS = 5_000;
/** 生成向量的任务最多隔这么久写一次盘（6.4 节） */
const EMBED_SAVE_INTERVAL_MS = 30_000;
/** 问答前最多等全文索引建好这么久（刚启动、刚换了仓库时，6.5 节） */
const INDEX_WAIT_MS = 15_000;
/** 查询向量的缓存：最近的这么多个查询（S-7：开着「语义」开关打字时，同一个查询不重复请求向量服务） */
const QUERY_CACHE_SIZE = 100;

const TEXT_SCHEMA = {
  type: "object",
  properties: { text: { type: "string" } },
  required: ["text"],
  additionalProperties: false,
};

const ORGANIZE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    description: { type: "string" },
    section: { type: "string" },
  },
  required: ["title", "tags", "description", "section"],
  additionalProperties: false,
};

/**
 * AI 要用的 core 里的东西（context.ts 装配时给）。一次操作开始时定下仓库（root），读文章、读目录树、
 * 对话记录、向量都按它：中途换了仓库，这次操作照样在原来的仓库里做完，不会写到新仓库里去（A-11）
 */
export interface AiDeps {
  dataDir: string;
  logger: Logger;
  settings(): Settings;
  secrets: SecretStore;
  /** 现在的内容仓库（真实路径）；没有时报 not_configured */
  vaultRoot(): Promise<string>;
  /** 现在的内容仓库的全文索引：换了仓库就是新仓库的；建好之前检索是空的 */
  index: Pick<SearchIndex, "retrieve" | "chunks" | "search" | "tags" | "status">;
  readDoc(root: string, docPath: string): Promise<Doc>;
  tree(root: string): Promise<TreeNode[]>;
  /**
   * 新建文章（A-6）：放进 root 这个仓库（它已经不是现在的仓库时报 cancelled）；sectionPath 为 null 时放进收集箱（C-5）；
   * 在写锁里做；date 写进 front matter
   */
  createNote(root: string, sectionPath: string | null, name: string, content: NewDocContent & { date?: Date }): Promise<{ path: string; version: string }>;
  emit(event: AiStreamEvent): void;
  /** Anthropic 的地址：应用总是给（官方地址；开发、端到端测试给本地的假服务，7.1 节）；不给时 SDK 认环境变量 ANTHROPIC_BASE_URL */
  anthropicBaseUrl?: string;
  /** 测试：换掉两个 SDK 的 fetch */
  fetch?: typeof fetch;
  /** 测试：后台补向量前等多久（默认 5 秒） */
  embedDelayMs?: number;
  /** 测试：问答前等索引建好最多等多久（默认 15 秒） */
  indexWaitMs?: number;
}

export interface AskInput {
  conversationId?: string;
  question: string;
  scope: AiScope;
  docPath?: string;
  /** 「当前文章」范围：编辑器里的正文（有没保存的修改时界面给）；不给就用文件里的 */
  docText?: string;
}

export interface AssistInput {
  action: AssistAction;
  docPath: string;
  selection: string;
  before: string;
  after: string;
  instruction?: string;
  /** 「总结全文」：编辑器里的正文（有没保存的修改时界面给）；不给就用文件里的 */
  docText?: string;
}

/** 测试密钥时用设置窗口里还没保存的值（A-1：地址和密钥要配对，改了地址先测一下） */
export interface SecretTestOverrides {
  model?: string;
  embedModel?: string;
  embedBaseUrl?: string;
}

function documentBlock(title: string, text: string): BetaRequestDocumentBlock {
  return {
    type: "document",
    source: { type: "text", media_type: "text/plain", data: text },
    title: title.length > DOCUMENT_TITLE_CHARS ? `${title.slice(0, DOCUMENT_TITLE_CHARS)}…` : title,
    citations: { enabled: true },
  };
}

/** 请求的公共部分（7.1 节）：beta 接口的服务端拒绝回退、effort、顶层的自动缓存 */
function baseParams(model: string, maxTokens: number): Pick<BetaMessageStreamParams, "model" | "max_tokens" | "cache_control" | "betas" | "fallbacks"> {
  return { model, max_tokens: maxTokens, cache_control: { type: "ephemeral" }, betas: [FALLBACK_BETA], fallbacks: "default" };
}

/** 结构化输出的结果：文字块拼起来是 JSON */
function parseJson(message: BetaMessage): unknown {
  try {
    return JSON.parse(textOf(message)) as unknown;
  } catch {
    throw new AppError("ai_error", "模型返回的格式不对，重新生成试试");
  }
}

function flattenSections(nodes: readonly TreeNode[], result: TreeNode[] = []): TreeNode[] {
  for (const node of nodes) {
    if (node.type === "section") {
      result.push(node);
      flattenSections(node.children ?? [], result);
    }
  }
  return result;
}

function flattenDocs(nodes: readonly TreeNode[], result: string[] = []): string[] {
  for (const node of nodes) {
    if (node.type === "article" && node.path) {
      result.push(node.path);
    }
    if (node.type === "section") {
      if (node.indexPath) {
        result.push(node.indexPath);
      }
      flattenDocs(node.children ?? [], result);
    }
  }
  return result;
}

function entryOf(chunk: Chunk): VectorEntry {
  return { id: chunk.id, path: chunk.path, hash: chunk.hash, private: chunk.private };
}

type VectorItem = { entry: VectorEntry; vector: ArrayLike<number> };

/**
 * 应用内的 AI（A-1～A-11、S-7，docs/architecture.md 第 7 节）：只在主进程里跑；密钥从 SecretStore 取。
 * 流式的结果经 emit 推给界面（delta、done、error），按流 ID 对上。
 */
export class AiService {
  readonly #deps: AiDeps;
  readonly #streams = new Map<string, AbortController>();
  /** 进行中的流（问答、写作辅助）：退出时等它们把已经生成的部分存好 */
  readonly #tasks = new Set<Promise<void>>();
  /** 正在回答的对话：同一个对话一次只答一个问题 */
  readonly #busy = new Set<string>();
  /** 新建了、第一轮还没答完的对话（还没写盘；出错了也留着，下一问接着用）：按仓库分开记 */
  readonly #drafts = new Map<string, ConversationFile>();
  readonly #conversationStores = new Map<string, ConversationStore>();
  readonly #vectorStores = new Map<string, Promise<VectorStore>>();
  /** 查询向量的缓存（按向量模型、地址、查询），最近用的在后面 */
  readonly #queryVectors = new Map<string, number[]>();
  #embedTimer: NodeJS.Timeout | undefined;
  #pendingEmbedPaths = new Set<string>();
  /** 攒下了整体的变化（目录改名、移动，合并带来的一批改动）：补的时候把全部文章核对一遍 */
  #pendingEmbedAll = false;
  /** 正在跑生成向量任务的仓库 */
  readonly #embedJobs = new Set<string>();
  /** 进行中的后台补向量（A-8）和停掉它的开关 */
  #backgroundEmbed: Promise<void> | null = null;
  #backgroundAbort: AbortController | null = null;
  #closed = false;

  constructor(deps: AiDeps) {
    this.#deps = deps;
  }

  // ---- 密钥、状态（A-1） ----

  async #key(name: SecretName): Promise<string> {
    const key = await this.#deps.secrets.get(name);
    if (!key) {
      throw new AppError(
        "not_configured",
        name === "anthropic" ? "还没有填 Anthropic 的 API 密钥：在设置的「AI」页填上" : "还没有填向量服务的密钥：在设置的「AI」页填上",
        { setting: "ai" },
      );
    }
    return key;
  }

  async #modelApi(): Promise<ModelApi> {
    return anthropicApi(await this.#key("anthropic"), {
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
      ...(this.#deps.anthropicBaseUrl ? { baseURL: this.#deps.anthropicBaseUrl } : {}),
    });
  }

  async #embedder(overrides: { model?: string; baseUrl?: string } = {}): Promise<Embedder> {
    const settings = this.#deps.settings();
    return voyageEmbedder({
      apiKey: await this.#key("voyage"),
      baseUrl: overrides.baseUrl ?? settings.ai.embedBaseUrl,
      model: overrides.model ?? settings.ai.embedModel,
      ...(this.#deps.fetch ? { fetch: this.#deps.fetch } : {}),
    });
  }

  /** 这个仓库在数据目录里的子目录：对话、向量按仓库分开存（A-11） */
  async #vaultDir(root: string, sub: string): Promise<string> {
    return path.join(this.#deps.dataDir, "vaults", await vaultId(root), sub);
  }

  async #conversations(root: string): Promise<ConversationStore> {
    const dir = await this.#vaultDir(root, "conversations");
    let store = this.#conversationStores.get(dir);
    if (!store) {
      store = new ConversationStore(dir, this.#deps.logger);
      this.#conversationStores.set(dir, store);
    }
    return store;
  }

  /** 这个仓库的向量（第一次用时从文件载入） */
  async #vectors(root: string): Promise<VectorStore> {
    const dir = await this.#vaultDir(root, "vectors");
    let store = this.#vectorStores.get(dir);
    if (!store) {
      store = (async () => {
        const vectors = new VectorStore();
        await vectors.open(dir);
        return vectors;
      })();
      this.#vectorStores.set(dir, store);
    }
    return store;
  }

  #draftKey(root: string, id: string): string {
    return `${root}\u0000${id}`;
  }

  async status(): Promise<AiStatus> {
    const settings = this.#deps.settings();
    const keys = await this.#deps.secrets.status();
    const info = await this.#deps
      .vaultRoot()
      .then((root) => this.#vectors(root))
      .then((store) => store.info())
      .catch(() => null);
    const modelMatches = info !== null && info.model === settings.ai.embedModel;
    return {
      model: settings.ai.model,
      keys,
      secretsUnavailable: this.#deps.secrets.unavailableReason(),
      vectors: info ? { model: info.model, count: info.count } : null,
      vectorModelChanged: info !== null && !modelMatches,
      semanticReady: keys.voyage && modelMatches,
      excludePrivate: settings.ai.excludePrivate,
    };
  }

  setSecret(name: SecretName, value: string): Promise<void> {
    return this.#deps.secrets.set(name, value);
  }

  clearSecret(name: SecretName): Promise<void> {
    return this.#deps.secrets.clear(name);
  }

  /** 测试密钥（A-1）：Anthropic 查一下模型（不花额度）；向量服务生成一个很短的向量。给了 overrides 就用它（设置窗口里还没保存的值） */
  async testSecret(name: SecretName, overrides: SecretTestOverrides = {}): Promise<SecretTestResult> {
    try {
      if (name === "anthropic") {
        const model = overrides.model?.trim() || this.#deps.settings().ai.model;
        await (await this.#modelApi()).checkModel(model).catch((error: unknown) => {
          throw aiErrorOf(error, model);
        });
        return { ok: true, message: `密钥可以用，模型 ${model} 可以调用` };
      }
      const embedModel = overrides.embedModel?.trim();
      const baseUrl = overrides.embedBaseUrl?.trim().replace(/\/+$/, "");
      const embedder = await this.#embedder({ ...(embedModel ? { model: embedModel } : {}), ...(baseUrl ? { baseUrl } : {}) });
      const [vector] = await embedder.embed(["测试"], "query");
      return { ok: true, message: `密钥可以用，向量的维数是 ${vector?.length ?? 0}` };
    } catch (error) {
      return { ok: false, message: errorMessage(error, "测试失败") };
    }
  }

  // ---- 流 ----

  #start(run: (signal: AbortSignal, streamId: string) => Promise<void>): string {
    if (this.#closed) {
      throw new AppError("cancelled", "应用正在退出");
    }
    const streamId = newId();
    const controller = new AbortController();
    this.#streams.set(streamId, controller);
    // 下一轮事件循环再开始：先让带流 ID 的回复回到界面，再推这个流的事件（界面按流 ID 对上，不然会丢）
    const task: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => run(controller.signal, streamId))
      .catch((error: unknown) => {
        const failure = isAppError(error) ? error : new AppError("internal", errorMessage(error, "出错了"));
        if (failure.code === "internal") {
          this.#deps.logger.error("AI 调用出错", error);
        }
        this.#deps.emit({ type: "error", streamId, code: failure.code, message: failure.message });
      })
      .finally(() => {
        this.#streams.delete(streamId);
        this.#tasks.delete(task);
      });
    this.#tasks.add(task);
    return streamId;
  }

  /** 停止生成（A-2、A-4）：已经生成的部分按各自的规则保留 */
  stop(streamId: string): void {
    this.#streams.get(streamId)?.abort();
  }

  // ---- 问答（A-2、A-3、A-11） ----

  #newConversation(question: string, model: string): ConversationFile {
    const now = Date.now();
    return { version: 1, id: newId(now), title: titleOf(question), createdAt: now, updatedAt: now, model, system: ASK_SYSTEM, messages: [], documents: [], turns: [] };
  }

  async #conversation(root: string, id: string): Promise<ConversationFile> {
    return this.#drafts.get(this.#draftKey(root, id)) ?? (await this.#conversations(root)).get(id);
  }

  /** 查询向量：同一个模型、地址、查询用缓存的（S-7 打字时、索引更新后重搜，不重复请求向量服务） */
  async #queryVector(embedder: Embedder, query: string, signal?: AbortSignal): Promise<number[] | null> {
    const key = `${embedder.model}\u0000${this.#deps.settings().ai.embedBaseUrl}\u0000${query}`;
    const cached = this.#queryVectors.get(key);
    if (cached) {
      this.#queryVectors.delete(key);
      this.#queryVectors.set(key, cached);
      return cached;
    }
    const [vector] = await embedder.embed([query], "query", signal);
    if (!vector) {
      return null;
    }
    this.#queryVectors.set(key, vector);
    if (this.#queryVectors.size > QUERY_CACHE_SIZE) {
      const oldest = this.#queryVectors.keys().next().value;
      if (oldest !== undefined) {
        this.#queryVectors.delete(oldest);
      }
    }
    return vector;
  }

  /** 这个仓库的语义检索（有向量、填了向量服务的密钥、模型对得上时才有） */
  async #semantic(root: string, signal?: AbortSignal): Promise<SemanticSearch | undefined> {
    const settings = this.#deps.settings();
    const keys = await this.#deps.secrets.status();
    const vectors = await this.#vectors(root);
    if (!keys.voyage || vectors.info()?.model !== settings.ai.embedModel) {
      return undefined;
    }
    const embedder = await this.#embedder();
    const excludePrivate = settings.ai.excludePrivate;
    return async (query, limit) => {
      const vector = await this.#queryVector(embedder, query, signal);
      return vector ? vectors.search(vector, limit, (entry) => !(excludePrivate && entry.private)).map((hit) => hit.entry.id) : [];
    };
  }

  /** 问答前等全文索引建好（刚启动、刚换了仓库时）：等不到就说明原因，不当作「没有检索到」 */
  async #waitForIndex(signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + (this.#deps.indexWaitMs ?? INDEX_WAIT_MS);
    for (;;) {
      const status = await this.#deps.index.status();
      if (status.ready) {
        return;
      }
      if (signal.aborted) {
        throw new AppError("cancelled", "已停止");
      }
      if (Date.now() >= deadline) {
        const progress = status.total > 0 ? `（已处理 ${status.done}/${status.total}）` : "";
        throw new AppError("busy", `全文索引还在建立${progress}，建好了再问`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  /** 「当前文章」范围的那一篇：没打开文章、私有而设置里不让 AI 读（A-9）时马上报错，不开流 */
  async #docForAsk(root: string, docPath: string | undefined): Promise<Doc> {
    if (!docPath) {
      throw new AppError("bad_request", "现在没有打开文章，不能按「当前文章」问");
    }
    const doc = await this.#deps.readDoc(root, docPath);
    if (this.#deps.settings().ai.excludePrivate && doc.props.private) {
      throw new AppError("bad_request", "设置里打开了「AI 不读取私有文章」，这篇是私有的，不能交给 AI");
    }
    return doc;
  }

  /** 这一轮的用户消息：文档（检索到的片段，或者当前文章）、说明、问题放在最后（7.2 节） */
  async #userContent(
    root: string,
    conversation: ConversationFile,
    input: AskInput,
    doc: Doc | null,
    signal: AbortSignal,
  ): Promise<{ content: BetaContentBlockParam[]; documents: StoredDocument[]; contextCount: number }> {
    const settings = this.#deps.settings();
    const content: BetaContentBlockParam[] = [];
    const documents: StoredDocument[] = [];
    if (doc) {
      // 编辑器里有没保存的修改时界面给了正文：按用户眼前的内容问
      const body = input.docText ?? doc.body;
      const hash = sha256Hex(body);
      const given = conversation.documents.some((item) => item.path === doc.path && item.hash === hash && item.headingNo === 0 && item.heading === "");
      if (given) {
        content.push({ type: "text", text: `（当前文章《${doc.title}》和前面给过的一样，见前面的文档。）` });
      } else if (body.trim()) {
        content.push(documentBlock(doc.title, body));
        documents.push({ path: doc.path, title: doc.title, heading: "", headingNo: 0, private: doc.props.private, hash });
      } else {
        content.push({ type: "text", text: `（当前文章《${doc.title}》是空的。）` });
      }
      content.push({ type: "text", text: input.question });
      return { content, documents, contextCount: given || body.trim() ? 1 : 0 };
    }
    await this.#waitForIndex(signal);
    const chunks = await retrieveChunks(this.#deps.index, input.question, {
      excludePrivate: settings.ai.excludePrivate,
      semantic: await this.#semantic(root, signal).catch(() => undefined),
      logger: this.#deps.logger,
    });
    if (signal.aborted) {
      throw new AppError("cancelled", "已停止");
    }
    // 检索期间换了内容仓库：索引已经是新仓库的了，这一问停下（不把别的仓库的片段交给模型）
    if ((await this.#deps.vaultRoot().catch(() => null)) !== root) {
      throw new AppError("cancelled", "内容仓库换了，这一问停下了");
    }
    for (const chunk of chunks) {
      if (!chunk.text.trim()) {
        continue;
      }
      content.push(documentBlock(chunk.heading ? `${chunk.docTitle} › ${chunk.heading}` : chunk.docTitle, chunk.text));
      documents.push({ path: chunk.path, title: chunk.docTitle, heading: chunk.heading, headingNo: chunk.headingNo, private: chunk.private, hash: sha256Hex(chunk.text) });
    }
    if (documents.length === 0) {
      content.push({ type: "text", text: "（这次没有在知识库里检索到相关片段。）" });
    }
    content.push({ type: "text", text: input.question });
    return { content, documents, contextCount: documents.length };
  }

  /**
   * 问一个问题（A-2）：先返回流 ID 和对话 ID，检索和回答都在流里做（检索期间也能停止）；
   * 回答经 delta 流过去，完成时 done 带这一轮（引用、出处、用量）。对话存进提问时的仓库
   */
  async ask(input: AskInput): Promise<AiStreamStart> {
    const question = input.question.trim();
    if (!question) {
      throw new AppError("bad_request", "问题不能为空");
    }
    const settings = this.#deps.settings();
    const model = settings.ai.model;
    const api = await this.#modelApi();
    const root = await this.#deps.vaultRoot();
    const store = await this.#conversations(root);
    const conversation = input.conversationId ? await this.#conversation(root, input.conversationId) : this.#newConversation(question, model);
    const doc = input.scope === "doc" ? await this.#docForAsk(root, input.docPath) : null;
    if (this.#busy.has(conversation.id)) {
      throw new AppError("busy", "这个对话还在回答上一个问题：等它答完，或者先停止");
    }
    const draftKey = this.#draftKey(root, conversation.id);
    if (!input.conversationId) {
      this.#drafts.set(draftKey, conversation);
    }
    this.#busy.add(conversation.id);
    try {
      const streamId = this.#start(async (signal, id) => {
        try {
          const user = await this.#userContent(root, conversation, { ...input, question }, doc, signal);
          const userMessage: BetaMessageParam = { role: "user", content: user.content };
          const params: BetaMessageStreamParams = {
            ...baseParams(model, MAX_TOKENS.ask),
            system: conversation.system,
            messages: [...conversation.messages, userMessage],
            output_config: { effort: EFFORT },
          };
          const outcome = await runStream(api, params, { signal, onText: (text) => this.#deps.emit({ type: "delta", streamId: id, text }) });
          const message = outcome.message;
          if (!message || (outcome.stopped && !message.content.some((block) => block.type === "text" && block.text.trim()))) {
            throw new AppError("cancelled", "已停止");
          }
          if (!outcome.stopped && message.stop_reason === "refusal") {
            throw refusalError(message);
          }
          const userIndex = conversation.messages.length;
          conversation.messages.push(userMessage, { role: "assistant", content: assistantContentForHistory(message.content, outcome.stopped) });
          conversation.documents.push(...user.documents);
          const turn: StoredTurn = {
            id: newId(),
            question,
            scope: input.scope,
            ...(input.scope === "doc" && input.docPath ? { docPath: input.docPath } : {}),
            at: Date.now(),
            contextCount: user.contextCount,
            usage: usageOf(message),
            model: message.model,
            requestedModel: model,
            stopped: outcome.stopped,
            userIndex,
            assistantIndex: userIndex + 1,
          };
          conversation.turns.push(turn);
          conversation.updatedAt = Date.now();
          await store.save(conversation);
          this.#drafts.delete(draftKey);
          this.#deps.emit({ type: "done", streamId: id, result: { kind: "ask", conversationId: conversation.id, turn: turnView(conversation, turn) } });
        } finally {
          this.#busy.delete(conversation.id);
        }
      });
      return { streamId, conversationId: conversation.id };
    } catch (error) {
      this.#busy.delete(conversation.id);
      throw error;
    }
  }

  // ---- 对话记录（A-6、A-11） ----

  async conversations(): Promise<AiConversationSummary[]> {
    return (await this.#conversations(await this.#deps.vaultRoot())).list();
  }

  async conversation(id: string): Promise<AiConversationView> {
    return conversationView(await this.#conversation(await this.#deps.vaultRoot(), id));
  }

  async deleteConversation(id: string): Promise<void> {
    if (this.#busy.has(id)) {
      throw new AppError("busy", "这个对话还在回答，先停止再删除");
    }
    const root = await this.#deps.vaultRoot();
    this.#drafts.delete(this.#draftKey(root, id));
    await (await this.#conversations(root)).delete(id);
  }

  /** 存为文章（A-6）：整段对话或其中一轮，私有，放在给的目录（不给就是收集箱），存进对话所在的仓库 */
  async saveAsDoc(input: { conversationId: string; turnId?: string; title: string; section: string | null }): Promise<{ path: string }> {
    const root = await this.#deps.vaultRoot();
    const conversation = await this.#conversation(root, input.conversationId);
    // 标题里的换行不能进 front matter：空白合成一个空格
    const title = input.title.replace(/\s+/g, " ").trim() || conversation.title;
    // 出处的相对链接相对新文章所在的目录；收集箱的位置要等建好才知道，先按设置算
    const sectionPath = (input.section ?? this.#deps.settings().inboxDir).replace(/^\/+|\/+$/g, "");
    const body = `\n${conversationMarkdown(conversation, { ...(input.turnId ? { turnId: input.turnId } : {}), sectionPath })}\n`;
    const created = await this.#deps.createNote(root, input.section, title, { title, body, private: true, date: new Date() });
    return { path: created.path };
  }

  // ---- 写作辅助（A-4） ----

  /** 写作辅助：结构化输出 { text }；界面不显示中间过程，done 带替换（插入）用的文字 */
  async assist(input: AssistInput): Promise<AiStreamStart> {
    const settings = this.#deps.settings();
    const api = await this.#modelApi();
    if (input.action === "custom" && !input.instruction?.trim()) {
      throw new AppError("bad_request", "「按我的要求改」要写一句要求");
    }
    const insert = INSERT_ACTIONS.includes(input.action);
    if (!insert && !input.selection.trim()) {
      throw new AppError("bad_request", `「${ASSIST_NAMES[input.action]}」要先选中一段文字`);
    }
    const doc = await this.#deps.readDoc(await this.#deps.vaultRoot(), input.docPath);
    if (settings.ai.excludePrivate && doc.props.private) {
      throw new AppError("bad_request", "设置里打开了「AI 不读取私有文章」，这篇是私有的，不能用写作辅助");
    }
    const lines = [`动作：${ASSIST_NAMES[input.action]}`, `说明：${ASSIST_INSTRUCTIONS[input.action]}`];
    if (input.action === "custom") {
      lines.push(`用户的要求：${input.instruction?.trim() ?? ""}`);
    }
    lines.push(`文章标题：${doc.title}`, "");
    if (input.action === "summarizeDoc") {
      // 编辑器里有没保存的修改时界面给了正文：总结用户眼前的内容
      lines.push("<全文>", input.docText ?? doc.body, "</全文>");
    } else {
      lines.push("<前文>", input.before.slice(-CONTEXT_CHARS), "</前文>");
      lines.push(insert ? "<光标在这里/>" : `<选中的文字>\n${input.selection}\n</选中的文字>`);
      lines.push("<后文>", input.after.slice(0, CONTEXT_CHARS), "</后文>");
    }
    const params: BetaMessageStreamParams = {
      ...baseParams(settings.ai.model, MAX_TOKENS.assist),
      system: ASSIST_SYSTEM,
      messages: [{ role: "user", content: lines.join("\n") }],
      output_config: { effort: EFFORT, format: { type: "json_schema", schema: TEXT_SCHEMA } },
    };
    const streamId = this.#start(async (signal, id) => {
      const outcome = await runStream(api, params, { signal });
      if (outcome.stopped || !outcome.message) {
        throw new AppError("cancelled", "已停止");
      }
      if (outcome.message.stop_reason === "refusal") {
        throw refusalError(outcome.message);
      }
      const parsed = parseJson(outcome.message) as { text?: unknown };
      if (typeof parsed.text !== "string") {
        throw new AppError("ai_error", "模型返回的格式不对，重新生成试试");
      }
      this.#deps.emit({
        type: "done",
        streamId: id,
        result: { kind: "assist", text: parsed.text, usage: usageOf(outcome.message), model: outcome.message.model },
      });
    });
    return { streamId };
  }

  // ---- 整理建议（A-5） ----

  async organize(docPath: string): Promise<OrganizeSuggestion> {
    const settings = this.#deps.settings();
    const excludePrivate = settings.ai.excludePrivate;
    const api = await this.#modelApi();
    const root = await this.#deps.vaultRoot();
    const doc = await this.#deps.readDoc(root, docPath);
    if (doc.kind !== "article") {
      throw new AppError("bad_request", "只有文章有整理建议");
    }
    if (excludePrivate && doc.props.private) {
      throw new AppError("bad_request", "设置里打开了「AI 不读取私有文章」，这篇是私有的，不能交给 AI");
    }
    // A-9：不读私有时，只用非私有文章的标签，目录列表里也没有私有目录
    const tags = (await this.#deps.index.tags({ excludePrivate })).slice(0, ORGANIZE_TAGS).map((item) => item.tag);
    const sections = flattenSections(await this.#deps.tree(root)).filter((node) => node.path && !(excludePrivate && node.private));
    const currentSection = path.posix.dirname(doc.path) === "." ? "" : path.posix.dirname(doc.path);
    const text = [
      `文章标题：${doc.title}`,
      `现在的标签：${doc.props.tags.join("、") || "（没有）"}`,
      `现在的摘要：${doc.props.description ?? "（没有）"}`,
      `现在的目录：${currentSection || "（根层）"}`,
      `已有的标签（按文章数从多到少）：${tags.join("、") || "（还没有）"}`,
      "目录列表（路径 — 标题）：",
      ...sections.map((node) => `- ${node.path} — ${node.title}`),
      "",
      "<文章正文>",
      doc.body.slice(0, ORGANIZE_BODY_CHARS),
      "</文章正文>",
    ].join("\n");
    const params: BetaMessageStreamParams = {
      ...baseParams(settings.ai.model, MAX_TOKENS.organize),
      system: ORGANIZE_SYSTEM,
      messages: [{ role: "user", content: text }],
      output_config: { effort: EFFORT, format: { type: "json_schema", schema: ORGANIZE_SCHEMA } },
    };
    const outcome = await runStream(api, params, { signal: new AbortController().signal });
    if (!outcome.message) {
      throw new AppError("cancelled", "已停止");
    }
    if (outcome.message.stop_reason === "refusal") {
      throw refusalError(outcome.message);
    }
    const parsed = parseJson(outcome.message) as { title?: unknown; tags?: unknown; description?: unknown; section?: unknown };
    const suggestedTags = Array.isArray(parsed.tags)
      ? [...new Set(parsed.tags.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim()).filter(Boolean))]
      : [];
    const wanted = typeof parsed.section === "string" ? parsed.section.trim().replace(/^\/+|\/+$/g, "") : "";
    // 目录必须是给模型列出的那些（7.3 节）：按路径找，不分大小写；找不到这一项不给
    const section = sections.find((node) => node.path?.toLowerCase() === wanted.toLowerCase())?.path ?? null;
    return {
      title: { current: doc.title, suggested: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : doc.title },
      tags: { current: doc.props.tags, suggested: suggestedTags },
      description: { current: doc.props.description ?? "", suggested: typeof parsed.description === "string" ? parsed.description.trim() : "" },
      section: { current: currentSection, suggested: section },
      usage: usageOf(outcome.message),
    };
  }

  // ---- 语义搜索（S-7） ----

  async semantic(query: string, limit: number): Promise<SemanticHit[]> {
    const semantic = await this.#semantic(await this.#deps.vaultRoot());
    if (!semantic) {
      throw new AppError("not_configured", "语义搜索要先生成向量（设置的「AI」页），并填好向量服务的密钥");
    }
    return semanticSearch(this.#deps.index, query, semantic, { limit, excludePrivate: this.#deps.settings().ai.excludePrivate });
  }

  // ---- 向量（A-8） ----

  /** 按目录树逐篇读这个仓库的文章、切片段（paths 给了时只读这几篇） */
  async #currentChunks(root: string, paths: readonly string[] | null, checkCancelled?: () => void): Promise<Chunk[]> {
    const docPaths = paths ?? flattenDocs(await this.#deps.tree(root));
    const chunks: Chunk[] = [];
    for (const docPath of docPaths) {
      checkCancelled?.();
      const doc = await this.#deps.readDoc(root, docPath).catch(() => null);
      if (doc && doc.kind !== "home") {
        chunks.push(...chunkDoc({ path: doc.path, title: doc.title, body: doc.body, private: doc.props.private }));
      }
    }
    return chunks;
  }

  /**
   * 计划里要生成的片段，分成内容一样的已有向量能沿用的（目录改名、文章移动以后 ID 变了、内容没变）和真要生成的。
   * 要在删掉旧记录之前做：旧记录里就有这些向量
   */
  #split(vectors: VectorStore, model: string, chunks: readonly Chunk[], missing: readonly string[]): { reused: VectorItem[]; todo: Chunk[] } {
    const byId = new Map(chunks.map((chunk) => [chunk.id, chunk]));
    const wanted = missing.flatMap((id) => {
      const chunk = byId.get(id);
      return chunk ? [chunk] : [];
    });
    const reusable = vectors.vectorsWithHashes(model, wanted.map((chunk) => chunk.hash));
    const reused: VectorItem[] = [];
    const todo: Chunk[] = [];
    for (const chunk of wanted) {
      const vector = reusable.get(chunk.hash);
      if (vector) {
        reused.push({ entry: entryOf(chunk), vector });
      } else {
        todo.push(chunk);
      }
    }
    return { reused, todo };
  }

  /**
   * 生成向量的任务（A-8，docs/architecture.md 6.4 节）：增量处理，进度写进任务的结果；最多 30 秒写一次盘，
   * 结束、失败、取消时也写（已经生成的不丢）。仓库在任务创建时就定下（root，和任务面板上显示的是同一个）：
   * 中途换了仓库，照样读原来的仓库、写原来的向量（不误删，也不把别的仓库的内容生成进来）。不给就是现在的仓库
   */
  async runEmbedJob(job: JobContext, root?: string): Promise<JobOutcome> {
    const settings = this.#deps.settings();
    root ??= await this.#deps.vaultRoot();
    const embedder = await this.#embedder();
    const vectors = await this.#vectors(root);
    this.#embedJobs.add(root);
    try {
      // 后台补向量正在做：停下它（任务会把全部核对一遍），等它收尾，两边不同时改向量
      this.#backgroundAbort?.abort();
      await this.#backgroundEmbed;
      job.stage("scan");
      const chunks = await this.#currentChunks(root, null, () => job.checkCancelled());
      job.checkCancelled();
      const info = vectors.info();
      if (info && info.model !== embedder.model) {
        job.log("info", `向量模型换了（${info.model} → ${embedder.model}），清空以后全部重新生成`);
        await vectors.clear();
      }
      const plan = vectors.plan(chunks, { excludePrivate: settings.ai.excludePrivate });
      const { reused, todo } = this.#split(vectors, embedder.model, chunks, plan.missing);
      job.log("info", `共 ${chunks.length} 个片段：要生成 ${todo.length} 个，沿用已有的 ${reused.length} 个，删掉 ${plan.stale.length} 个`);
      vectors.remove(plan.stale);
      if (reused.length > 0) {
        vectors.upsert(embedder.model, reused);
      }
      await vectors.save();
      job.stage("embed");
      let done = 0;
      job.result({ embed: { done, total: todo.length } });
      // 每批都重写整个向量文件太重（3000 篇时一个文件上百 MB）：攒着，最多 30 秒写一次；结束、失败、取消时写掉剩下的
      let unsaved = false;
      let savedAt = Date.now();
      try {
        for (const batch of embedBatches(todo, embedText)) {
          job.checkCancelled();
          let embeddings: number[][];
          try {
            embeddings = await embedAll(embedder, batch.map(embedText), "document", job.signal);
          } catch (error) {
            throw job.signal.aborted ? new AppError("cancelled", "已取消") : embedErrorOf(error);
          }
          vectors.upsert(
            embedder.model,
            batch.map((chunk, index) => ({ entry: entryOf(chunk), vector: embeddings[index] ?? [] })),
          );
          unsaved = true;
          if (Date.now() - savedAt >= EMBED_SAVE_INTERVAL_MS) {
            await vectors.save();
            unsaved = false;
            savedAt = Date.now();
          }
          done += batch.length;
          job.result({ embed: { done, total: todo.length } });
          job.log("info", `已生成 ${done}/${todo.length}`);
        }
      } finally {
        if (unsaved) {
          await vectors.save();
        }
      }
      const count = vectors.info()?.count ?? 0;
      const kept = reused.length > 0 ? `，沿用 ${reused.length} 个` : "";
      return { status: "success", message: `向量已生成：这次新生成 ${todo.length} 个片段${kept}，删掉 ${plan.stale.length} 个，现在共 ${count} 个` };
    } finally {
      this.#embedJobs.delete(root);
    }
  }

  /**
   * 文章保存、被外部改动后（A-8）：生成过向量、填了密钥、模型对得上时，等一会儿没有新的改动，在后台补上这几篇的向量。
   * "all"：一批里有目录的变化（改名、移动、合并带来的新目录），把全部文章核对一遍。不进任务列表；出错只记日志
   */
  scheduleEmbedUpdate(paths: readonly string[] | "all"): void {
    if (this.#closed) {
      return;
    }
    if (paths === "all") {
      this.#pendingEmbedAll = true;
    } else {
      for (const docPath of paths) {
        if (docPath.toLowerCase().endsWith(".md")) {
          this.#pendingEmbedPaths.add(docPath);
        }
      }
    }
    if (!this.#pendingEmbedAll && this.#pendingEmbedPaths.size === 0) {
      return;
    }
    clearTimeout(this.#embedTimer);
    this.#embedTimer = setTimeout(() => this.#embedPending(), this.#deps.embedDelayMs ?? EMBED_UPDATE_DELAY_MS);
    this.#embedTimer.unref();
  }

  /** 换了内容仓库（C-1）：攒着的、正在补的都是上一个仓库的，丢掉、停下 */
  vaultChanged(): void {
    clearTimeout(this.#embedTimer);
    this.#pendingEmbedPaths.clear();
    this.#pendingEmbedAll = false;
    this.#backgroundAbort?.abort();
  }

  /** 等的时间到了：开始一次后台补向量 */
  #embedPending(): void {
    if (this.#closed) {
      return;
    }
    if (this.#backgroundEmbed) {
      // 上一次后台补还没做完：做完以后再补这几篇
      this.scheduleEmbedUpdate([]);
      return;
    }
    const paths = this.#pendingEmbedAll ? null : [...this.#pendingEmbedPaths];
    this.#pendingEmbedAll = false;
    this.#pendingEmbedPaths.clear();
    const controller = new AbortController();
    this.#backgroundAbort = controller;
    this.#backgroundEmbed = this.#embedPaths(paths, controller.signal)
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          this.#deps.logger.warn("后台补向量失败（下次生成向量时会补上）", error);
        }
      })
      .finally(() => {
        this.#backgroundEmbed = null;
        this.#backgroundAbort = null;
      });
  }

  /**
   * 补这几篇（null 是全部）的向量：先把要的向量都拿到，再一起改、写盘；中途停了（换仓库、退出、任务开始）什么都不改。
   * 核对全部时只沿用（内容没变的）、删掉没了的、改私有标记，只给原来就有向量的文章生成：从没生成过的
   * （任务失败、取消时剩下的，合并带来的新文章）留给「生成向量」任务——不在后台悄悄花额度、也取消不了
   */
  async #embedPaths(paths: readonly string[] | null, signal: AbortSignal): Promise<void> {
    const root = await this.#deps.vaultRoot();
    if (this.#embedJobs.has(root)) {
      // 这个仓库的生成向量任务在跑：做完以后再补（多半已经是新的，不会再请求）
      this.scheduleEmbedUpdate(paths ?? "all");
      return;
    }
    const settings = this.#deps.settings();
    const keys = await this.#deps.secrets.status();
    const vectors = await this.#vectors(root);
    // 没生成过、换了向量模型（要跑一次任务）、没填密钥：不在后台补
    if (!keys.voyage || vectors.info()?.model !== settings.ai.embedModel || signal.aborted) {
      return;
    }
    const embedder = await this.#embedder();
    const chunks = await this.#currentChunks(root, paths, () => {
      if (signal.aborted) {
        throw new AppError("cancelled", "后台补向量停下了");
      }
    });
    const embedded = paths ? null : vectors.paths();
    const plan = vectors.plan(chunks, { excludePrivate: settings.ai.excludePrivate, ...(paths ? { paths: new Set(paths) } : {}) });
    const split = this.#split(vectors, embedder.model, chunks, plan.missing);
    const reused = split.reused;
    let todo = split.todo;
    if (embedded) {
      // 原来就有向量的文章才补；移动、改名了的也算：有片段沿用了旧向量的，或者旧路径不在了、文件名一样的（目录改名后的目录页、
      // 移动的同时改了内容的文章）。从没生成过的留给任务
      const present = new Set(chunks.map((chunk) => chunk.path));
      const goneNames = new Set([...embedded].filter((docPath) => !present.has(docPath)).map((docPath) => path.posix.basename(docPath)));
      const moved = new Set(reused.map((item) => item.entry.path));
      todo = todo.filter((chunk) => embedded.has(chunk.path) || moved.has(chunk.path) || goneNames.has(path.posix.basename(chunk.path)));
    }
    const fresh: VectorItem[] = [...reused];
    for (const batch of embedBatches(todo, embedText)) {
      const embeddings = await embedAll(embedder, batch.map(embedText), "document", signal);
      fresh.push(...batch.map((chunk, index) => ({ entry: entryOf(chunk), vector: embeddings[index] ?? [] })));
    }
    if (signal.aborted || (plan.stale.length === 0 && fresh.length === 0 && plan.relabeled === 0)) {
      return;
    }
    vectors.remove(plan.stale);
    if (fresh.length > 0) {
      vectors.upsert(embedder.model, fresh);
    }
    await vectors.save();
  }

  /** 退出时：停掉进行中的生成和后台补向量，等它们收好尾（问答把已经生成的部分存好、向量写完） */
  async close(): Promise<void> {
    this.#closed = true;
    clearTimeout(this.#embedTimer);
    for (const controller of this.#streams.values()) {
      controller.abort();
    }
    this.#backgroundAbort?.abort();
    await Promise.all([...this.#tasks, this.#backgroundEmbed]);
  }
}
