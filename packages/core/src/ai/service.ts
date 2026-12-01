import path from "node:path";
import { z } from "zod";
import {
  AI_TOOL_INFO,
  type AiConversationSummary,
  type AiConversationView,
  type AiMode,
  type AiScope,
  type AiStatus,
  type AiStreamEvent,
  type AiStreamStart,
  type AiTestResult,
  type AiTool,
  type AiToolStatus,
  type AiTurn,
  type OrganizeSuggestion,
} from "../contract/ai.ts";
import { AppError, errorMessage, isAppError } from "../contract/errors.ts";
import type { Settings } from "../contract/settings.ts";
import type { Doc, TreeNode } from "../contract/vault.ts";
import type { SearchIndex } from "../index/service.ts";
import type { Logger } from "../logger.ts";
import { vaultId } from "../settings/state.ts";
import type { NewDocContent } from "../vault/docs.ts";
import { answerText, type CitedChunk, citeAnswer, webSourcesOf } from "./cite.ts";
import { type ConversationFile, conversationMarkdown, conversationView, ConversationStore, newId, titleOf } from "./conversations.ts";
import { askPrompt, organizePrompt, type PromptQuote, TEST_PROMPT, translatePrompt } from "./prompts.ts";
import { retrieveChunks } from "./retrieve.ts";
import { findTools, runTool, type ToolRunResult, toolNotFound } from "./tools.ts";

/** 整理建议：正文最多这么多字 */
const ORGANIZE_BODY_CHARS = 60_000;
/** 问答前最多等全文索引建好这么久（刚启动、刚换了仓库时，6.4 节） */
const INDEX_WAIT_MS = 15_000;

/** 整理建议的回答（7.3 节）：只要这两项 */
const organizeSchema = z.object({ title: z.string(), section: z.string() });

/**
 * AI 要用的 core 里的东西（context.ts 装配时给）。一次操作开始时定下仓库（root），读文章、读目录树、
 * 对话记录都按它：中途换了仓库，这次操作照样在原来的仓库里做完，不会写到新仓库里去（A-11）
 */
export interface AiDeps {
  dataDir: string;
  logger: Logger;
  settings(): Settings;
  /** 现在的内容仓库（真实路径）；没有时报 not_configured */
  vaultRoot(): Promise<string>;
  /** 现在的内容仓库的全文索引：换了仓库就是新仓库的；建好之前检索是空的 */
  index: Pick<SearchIndex, "retrieve" | "status">;
  readDoc(root: string, docPath: string): Promise<Doc>;
  tree(root: string): Promise<TreeNode[]>;
  /**
   * 新建文章（A-6）：放进 root 这个仓库（它已经不是现在的仓库时报 cancelled）；sectionPath 为 null 时放进收集箱（C-5）；
   * 在写锁里做
   */
  createNote(root: string, sectionPath: string | null, name: string, content: NewDocContent): Promise<{ path: string; version: string }>;
  emit(event: AiStreamEvent): void;
  /** 测试用的假工具（只有没打包时认的 SOLOLOG_AI_TOOL_PATH，7.1 节）：三个工具的命令都换成它 */
  toolPath?: string;
  /** 测试：问答前等索引建好最多等多久（默认 15 秒） */
  indexWaitMs?: number;
  /** 测试：拉起工具后多久没有输出算失败（默认 120 秒） */
  noOutputMs?: number;
}

export interface AskInput {
  conversationId?: string;
  /** AI 搜索时是空的 */
  question: string;
  scope: AiScope;
  mode: AiMode;
  docPath?: string;
  /** 「当前文章」范围：编辑器里的正文（有没保存的修改时界面给）；不给就用文件里的 */
  docText?: string;
  /** 划词的「问 AI」「AI 搜索」：选中的文字、前后文、文章标题（A-4） */
  quote?: PromptQuote;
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

/** 翻译的方向（A-4）：选中的文字里汉字占一半以上就译成英文，否则译成中文 */
export function translateTarget(text: string): "英文" | "中文" {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  return letters > 0 && han * 2 >= letters ? "英文" : "中文";
}

/** 整理建议的回答（7.3 节）：取第一个 {…}，按 zod 校验；不合格报 ai_error */
export function parseOrganize(text: string): { title: string; section: string } {
  const start = text.indexOf("{");
  for (let end = text.indexOf("}", start); start >= 0 && end >= 0; end = text.indexOf("}", end + 1)) {
    try {
      const parsed = organizeSchema.safeParse(JSON.parse(text.slice(start, end + 1)));
      if (parsed.success) {
        return parsed.data;
      }
      break;
    } catch {
      // 还没到这个对象的结尾（标题里有 }），接着往后找
    }
  }
  throw new AppError("ai_error", "AI 没按格式回答，请重试");
}

/**
 * 应用内的 AI（A-1～A-11，docs/architecture.md 第 7 节）：只在主进程里跑；每次用 AI 拉起一次设置里选的命令行工具。
 * 流式的结果经 emit 推给界面（delta、done、error），按流 ID 对上。
 */
export class AiService {
  readonly #deps: AiDeps;
  readonly #streams = new Map<string, AbortController>();
  /** 进行中的操作（流、整理建议、测试）：退出时停掉，等它们收尾（问答把已经生成的部分存好） */
  readonly #tasks = new Set<Promise<unknown>>();
  readonly #controllers = new Set<AbortController>();
  /** 正在回答的对话：同一个对话一次只答一个问题 */
  readonly #busy = new Set<string>();
  /** 新建了、第一轮还没答完的对话（还没写盘；出错了也留着，下一问接着用）：按仓库分开记 */
  readonly #drafts = new Map<string, ConversationFile>();
  readonly #conversationStores = new Map<string, ConversationStore>();
  /** 三个工具找没找到（A-1）：缓存着，打开设置窗口、点「测试」时再找一次（7.1 节） */
  #tools: Promise<AiToolStatus[]> | null = null;
  #closed = false;

  constructor(deps: AiDeps) {
    this.#deps = deps;
  }

  // ---- 工具（A-1） ----

  #findTools(refresh: boolean): Promise<AiToolStatus[]> {
    if (refresh || !this.#tools) {
      const found = findTools(this.#deps.dataDir, this.#deps.toolPath);
      this.#tools = found;
      // 找的时候出了意外：下次重找
      found.catch(() => {
        if (this.#tools === found) {
          this.#tools = null;
        }
      });
    }
    return this.#tools;
  }

  async status(refresh = false): Promise<AiStatus> {
    return { tool: this.#deps.settings().ai.tool, tools: await this.#findTools(refresh) };
  }

  /** 设置里选的工具和它的命令：缓存里没找到就再找一次（可能刚装好），还是没有报 command_not_found */
  async #command(): Promise<{ tool: AiTool; command: string }> {
    const tool = this.#deps.settings().ai.tool;
    for (const refresh of [false, true]) {
      const found = (await this.#findTools(refresh)).find((item) => item.tool === tool)?.path;
      if (found) {
        return { tool, command: found };
      }
    }
    throw toolNotFound(tool);
  }

  /** 拉起一次工具；命令不见了（卸载了）就把缓存作废，下次重找 */
  async #run(tool: AiTool, command: string, prompt: string, mode: AiMode, signal: AbortSignal, onDelta?: (text: string) => void): Promise<ToolRunResult> {
    try {
      return await runTool({
        tool,
        command,
        prompt,
        mode,
        dataDir: this.#deps.dataDir,
        signal,
        logger: this.#deps.logger,
        ...(onDelta ? { onDelta } : {}),
        ...(this.#deps.noOutputMs !== undefined ? { noOutputMs: this.#deps.noOutputMs } : {}),
      });
    } catch (error) {
      if (isAppError(error) && error.code === "command_not_found") {
        this.#tools = null;
      }
      throw error;
    }
  }

  /** 不是流的操作（整理建议、测试）：退出时也停掉它、等它收尾 */
  async #tracked<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.#closed) {
      throw new AppError("cancelled", "应用正在退出");
    }
    const controller = new AbortController();
    this.#controllers.add(controller);
    const task = run(controller.signal);
    this.#tasks.add(task);
    try {
      return await task;
    } finally {
      this.#controllers.delete(controller);
      this.#tasks.delete(task);
    }
  }

  /**
   * 测试工具（A-1）：发一句最短的话，拿到回答就算能用；显示版本，工具报了模型名就写上。先重新找一遍命令。
   * 用的是设置窗口里正选着的那个（还没保存也算）
   */
  async test(tool: AiTool): Promise<AiTestResult> {
    const { name } = AI_TOOL_INFO[tool];
    try {
      const found = (await this.#findTools(true)).find((item) => item.tool === tool);
      if (!found?.path) {
        throw toolNotFound(tool);
      }
      const command = found.path;
      const result = await this.#tracked((signal) => this.#run(tool, command, TEST_PROMPT, "ask", signal));
      if (result.stopped) {
        throw new AppError("cancelled", "已停止");
      }
      const version = found.version ? ` ${found.version}` : "";
      const model = result.model ? `，模型 ${result.model}` : "（模型用它自己设置里的默认值）";
      return { ok: true, message: `能用：${name}${version}${model}` };
    } catch (error) {
      return { ok: false, message: errorMessage(error, "测试失败") };
    }
  }

  // ---- 流 ----

  /** 这个仓库在数据目录里的子目录：对话按仓库分开存（A-11） */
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

  #draftKey(root: string, id: string): string {
    return `${root}\u0000${id}`;
  }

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

  /** 停止生成（A-2、A-4）：结束工具的进程树，已经生成的部分保留 */
  stop(streamId: string): void {
    this.#streams.get(streamId)?.abort();
  }

  // ---- 问答（A-2～A-4、A-11） ----

  #newConversation(title: string): ConversationFile {
    const now = Date.now();
    return { version: 2, id: newId(now), title: titleOf(title), createdAt: now, updatedAt: now, turns: [] };
  }

  async #conversation(root: string, id: string): Promise<ConversationFile> {
    return this.#drafts.get(this.#draftKey(root, id)) ?? (await this.#conversations(root)).get(id);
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

  /** 「当前文章」范围的那一篇：没打开文章时马上报错，不开流 */
  async #docForAsk(root: string, docPath: string | undefined): Promise<Doc> {
    if (!docPath) {
      throw new AppError("bad_request", "现在没有打开文章，不能按「当前文章」问");
    }
    return this.#deps.readDoc(root, docPath);
  }

  /**
   * 这一轮交给 AI 的片段（7.2 节）：「当前文章」是整篇（编辑器里眼前的正文），编号 [1]；「整个知识库」按 6.4 节检索——
   * 问 AI 用选中的文字加问题查，AI 搜索用选中的文字查
   */
  async #chunksFor(root: string, input: AskInput, doc: Doc | null, signal: AbortSignal): Promise<CitedChunk[]> {
    if (doc) {
      const text = input.docText ?? doc.body;
      return text.trim() ? [{ path: doc.path, title: doc.title, heading: "", headingNo: 0, private: doc.props.private, text }] : [];
    }
    await this.#waitForIndex(signal);
    const query = [input.quote?.text, input.question].filter(Boolean).join("\n");
    const chunks = await retrieveChunks(this.#deps.index, query);
    if (signal.aborted) {
      throw new AppError("cancelled", "已停止");
    }
    // 检索期间换了内容仓库：索引已经是新仓库的了，这一问停下（不把别的仓库的片段交给 AI）
    if ((await this.#deps.vaultRoot().catch(() => null)) !== root) {
      throw new AppError("cancelled", "内容仓库换了，这一问停下了");
    }
    return chunks
      .filter((chunk) => chunk.text.trim())
      .map((chunk) => ({ path: chunk.path, title: chunk.docTitle, heading: chunk.heading, headingNo: chunk.headingNo, private: chunk.private, text: chunk.text }));
  }

  /**
   * 问一个问题（A-2）、划词的「问 AI」（quote）、AI 搜索（mode 为 search，A-4）：先返回流 ID 和对话 ID，
   * 检索和回答都在流里做（检索期间也能停止）；回答经 delta 流过去，完成时 done 带这一轮（引用、出处、用量）。
   * 对话存进提问时的仓库
   */
  async ask(input: AskInput): Promise<AiStreamStart> {
    const question = input.question.trim();
    const quote = input.quote?.text.trim() ? input.quote : undefined;
    if (input.mode === "ask" && !question) {
      throw new AppError("bad_request", "问题不能为空");
    }
    if (input.mode === "search" && !quote) {
      throw new AppError("bad_request", "AI 搜索要先选中文字");
    }
    // 划词的两项按「整个知识库」检索（A-4）
    const scope: AiScope = quote ? "vault" : input.scope;
    const { tool, command } = await this.#command();
    const root = await this.#deps.vaultRoot();
    const store = await this.#conversations(root);
    const conversation = input.conversationId
      ? await this.#conversation(root, input.conversationId)
      : this.#newConversation(question || `AI 搜索：${quote?.text ?? ""}`);
    const doc = scope === "doc" ? await this.#docForAsk(root, input.docPath) : null;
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
          const at = Date.now();
          const chunks = await this.#chunksFor(root, { ...input, question }, doc, signal);
          const prompt = askPrompt({
            mode: input.mode,
            history: conversation.turns.map((turn) => ({
              question: turn.question,
              ...(turn.quote ? { quote: turn.quote.text } : {}),
              answer: answerText(turn.answer),
            })),
            chunks,
            ...(quote ? { quote } : {}),
            question,
          });
          const result = await this.#run(tool, command, prompt, input.mode, signal, (text) => this.#deps.emit({ type: "delta", streamId: id, text }));
          // 一个字还没生成就停止的，这一轮不记（A-2）
          if (result.stopped && !result.text.trim()) {
            throw new AppError("cancelled", "已停止");
          }
          const cited = citeAnswer(result.text, chunks);
          const turn: AiTurn = {
            id: newId(),
            question,
            ...(quote ? { quote: { text: quote.text, title: quote.title } } : {}),
            mode: input.mode,
            scope,
            ...(scope === "doc" && input.docPath ? { docPath: input.docPath } : {}),
            at,
            contextCount: chunks.length,
            answer: cited.answer,
            sources: cited.sources,
            webSources: input.mode === "search" ? webSourcesOf(result.text) : [],
            usage: result.usage,
            tool,
            ...(result.model ? { model: result.model } : {}),
            stopped: result.stopped,
          };
          conversation.turns.push(turn);
          conversation.updatedAt = Date.now();
          await store.save(conversation);
          this.#drafts.delete(draftKey);
          this.#deps.emit({ type: "done", streamId: id, result: { kind: "ask", conversationId: conversation.id, turn } });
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

  /** 翻译（A-4）：汉字占一半以上译成英文，否则译成中文；译文流式推过去，只显示、不改原文 */
  async translate(text: string): Promise<AiStreamStart> {
    const source = text.trim();
    if (!source) {
      throw new AppError("bad_request", "要翻译的文字不能为空");
    }
    const { tool, command } = await this.#command();
    const streamId = this.#start(async (signal, id) => {
      const result = await this.#run(tool, command, translatePrompt(source, translateTarget(source)), "ask", signal, (delta) =>
        this.#deps.emit({ type: "delta", streamId: id, text: delta }),
      );
      if (result.stopped) {
        throw new AppError("cancelled", "已停止");
      }
      this.#deps.emit({
        type: "done",
        streamId: id,
        result: { kind: "translate", text: result.text.trim(), usage: result.usage, tool, ...(result.model ? { model: result.model } : {}) },
      });
    });
    return { streamId };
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
    const created = await this.#deps.createNote(root, input.section, title, { title, body, private: true });
    return { path: created.path };
  }

  // ---- 整理建议（A-5） ----

  async organize(docPath: string): Promise<OrganizeSuggestion> {
    const { tool, command } = await this.#command();
    const root = await this.#deps.vaultRoot();
    const doc = await this.#deps.readDoc(root, docPath);
    if (doc.kind !== "article") {
      throw new AppError("bad_request", "只有文章有整理建议");
    }
    const sections = flattenSections(await this.#deps.tree(root)).filter((node) => node.path);
    const currentSection = path.posix.dirname(doc.path) === "." ? "" : path.posix.dirname(doc.path);
    const prompt = organizePrompt({
      title: doc.title,
      section: currentSection,
      sections: sections.map((node) => ({ path: node.path ?? "", title: node.title })),
      body: doc.body.slice(0, ORGANIZE_BODY_CHARS),
    });
    const result = await this.#tracked((signal) => this.#run(tool, command, prompt, "ask", signal));
    if (result.stopped) {
      throw new AppError("cancelled", "已停止");
    }
    const parsed = parseOrganize(result.text);
    const wanted = parsed.section.trim().replace(/^\/+|\/+$/g, "");
    // 目录必须是给 AI 列出的那些（7.3 节）：按路径找，不分大小写；找不到这一项不给
    const section = sections.find((node) => node.path?.toLowerCase() === wanted.toLowerCase())?.path ?? null;
    return {
      title: { current: doc.title, suggested: parsed.title.trim() || doc.title },
      section: { current: currentSection, suggested: section },
      usage: result.usage,
      tool,
    };
  }

  /** 退出时：停掉进行中的工具（结束进程树），等它们收好尾（问答把已经生成的部分存好） */
  async close(): Promise<void> {
    this.#closed = true;
    for (const controller of [...this.#streams.values(), ...this.#controllers]) {
      controller.abort();
    }
    await Promise.allSettled([...this.#tasks]);
  }
}
