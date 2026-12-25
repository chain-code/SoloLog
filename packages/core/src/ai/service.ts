import path from "node:path";
import { randomUUID } from "node:crypto";
import { emptySkill, type DraftInput } from "../contract/workspace.ts";
import { z } from "zod";
import { AI_TOOL_INFO, type AiActivity, type AiMaterials, type AiConversationSummary, type AiConversationView, type AiEffort, type AiMode, type AiModelOptions, type AiStatus, type AiStreamEvent, type AiStreamStart, type AiTestResult, type AiTool, type AiToolStatus, type AiTurn, type OrganizeSuggestion } from "../contract/ai.ts";
import { AppError, errorMessage, isAppError } from "../contract/errors.ts";
import type { Settings } from "../contract/settings.ts";
import type { Doc, TreeNode } from "../contract/vault.ts";
import type { Logger } from "../logger.ts";
import { vaultId } from "../settings/state.ts";
import { answerText } from "./cite.ts";
import { checkBinding, collect, skillFrom, type Materials, type MaterialAccess } from "./materials.ts";
import { Edits } from "./editing.ts";
import { answerMarkdown, type ConversationFile, conversationMarkdown, conversationView, ConversationStore, newId, titleOf } from "./conversations.ts";
import { askPrompt, organizePrompt, type PromptDoc, type PromptQuote, TEST_PROMPT, translatePrompt } from "./prompts.ts";
import { aiCommand, findTools, type McpServer, runTool, type ToolRunResult } from "./tools.ts";

/** 整理建议：正文最多这么多字 */
const ORGANIZE_BODY_CHARS = 60_000;

/** 整理建议的回答（7.3 节）：只要这两项 */
const organizeSchema = z.object({ title: z.string(), section: z.string() });

/**
 * AI 要用的 core 里的东西（context.ts 装配时给）。一次操作开始时定下仓库（root），读文章、读目录树、
 * 对话记录、交给 MCP 服务的仓库都按它：中途换了仓库，这次操作照样在原来的仓库里做完，不会写到新仓库里去（A-11）
 */
export interface AiDeps {
  dataDir: string;
  logger: Logger;
  settings(): Settings;
  /** 现在的内容仓库（真实路径）；没有时报 not_configured */
  vaultRoot(): Promise<string>;
  readDoc(root: string, docPath: string): Promise<Doc>;
  /** 知识库约定的正文（K-6）：问答、整理建议时放进提示词（7.2、7.3 节）；没有时是 null */
  guide(root: string): Promise<string | null>;
  tree(root: string): Promise<TreeNode[]>;
  emit(event: AiStreamEvent): void;
  /**
   * 应用自带的 MCP 服务怎么拉起（应用的程序以 Node 方式跑打好的单文件，第 8 节）：问答时加上 --vault、--read-only
   * 交给 AI 工具查知识库（7.1 节）。由应用给，core 不知道单文件在哪
   */
  mcpServer: McpServer;
  materials?: MaterialAccess;
  mcpTurn?: (root:string,streamId:string,signal:AbortSignal) => Promise<{ env:Record<string,string>;close():Promise<void> }>;
  /** 测试用的假工具（只有没打包时认的 SOLOLOG_AI_TOOL_PATH，7.1 节）：三个工具的命令都换成它 */
  toolPath?: string;
  /** 测试：拉起工具后多久没有输出算失败（默认 120 秒） */
  noOutputMs?: number;
}

export interface AskInput {
  materials?:AiMaterials;
  conversationId?: string;
  /** AI-03 只覆盖当前对话的思考强度 */
  effort?: AiEffort;
  /** AI 搜索时是空的 */
  question: string;
  mode: AiMode;
  /** 正在看的文章（A-2）：标题和路径，读不读由 AI 定；没打开文章时不给 */
  doc?: PromptDoc;
  /** 划词的「问 AI」「AI 搜索」：选中的文字、前后文、文章标题（A-4） */
  quote?: PromptQuote;
}


interface Question extends AskInput {
  context?: Materials;
}

function questionInput(input:AskInput):Question {
  const question = input.question.trim();
  const quote = input.quote?.text.trim() ? input.quote : undefined;
  if (input.mode === "ask" && !question) {
    throw new AppError("bad_request", "问题不能为空");
  }
  if (input.mode === "search" && !quote) {
    throw new AppError("bad_request", "AI 搜索要先选中文字");
  }
  if (input.materials && quote) {
    throw new AppError("bad_request","划词不能指定修改或其他资料");
  }
  return { ...input, question,quote };
}

function answerTurn(input:Question, at:number, ai:Settings["ai"], result:ToolRunResult, text:string):AiTurn {
  const { quote,question,context:materials } = input;
  return {
    id: newId(),
    question,
    ...(quote ? { quote: { text: quote.text, title: quote.title } } : {}),
    mode: input.mode,
    at,
    answer: [{ text, cites: [] }],
    ...(materials?.references.length ? { references:materials.references } : {}),
    ...(materials?.target && input.materials?.target ? { target:{ ...input.materials.target,title:materials.target.title } } : {}),
    sources: [],
    webSources: [],
    usage: result.usage,
    ...(result.model ? { model: result.model } : {}),
    ...ai,
    stopped: result.stopped,
  };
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
  readonly #edits = new Edits();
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
      const found = Promise.resolve(this.#tools).then(previous =>
        findTools(this.#deps.dataDir, this.#deps.toolPath, previous ?? []));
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
  async #command(effort?: AiEffort): Promise<{ ai: Settings["ai"]; command: string }> {
    const ai = { ...this.#deps.settings().ai, ...(effort ? { effort } : {}) };
    let status = await this.status();
    if (!status.tools.some(item => item.tool === ai.tool && item.path)) status = await this.status(true);
    const {command} = aiCommand(ai, status);
    return { ai, command };
  }

  /**
   * 拉起一次工具；web：联网（「测试」以外都是，A-1）；ask：问答的，接上只读的 MCP 服务查 root 这个仓库，
   * onActivity 推正在做什么（A-2）。命令不见了（卸载了）就把缓存作废，下次重找
   */
  async #run(
    ai: Settings["ai"],
    command: string,
    prompt: string,
    web: boolean,
    signal: AbortSignal,
    onDelta?: (text: string) => void,
    ask?: { root: string; id:string; onActivity: (activity: AiActivity) => void },
  ): Promise<ToolRunResult> {
    const { mcpServer } = this.#deps;
    const ticket = ask ? await this.#deps.mcpTurn?.(ask.root,ask.id,signal) : undefined;
    try {
      return await runTool({
        ...ai,
        command,
        prompt,
        web,
        dataDir: this.#deps.dataDir,
        signal,
        logger: this.#deps.logger,
        ...(onDelta ? { onDelta } : {}),
        ...(ask
          ? {
              onActivity: ask.onActivity,
              mcp: { ...mcpServer, args: [...mcpServer.args, "--vault", ask.root, "--read-only"], env:{ ...mcpServer.env,...ticket?.env } },
            }
          : {}),
        ...(this.#deps.noOutputMs !== undefined ? { noOutputMs: this.#deps.noOutputMs } : {}),
      });
    } catch (error) {
      if (isAppError(error) && error.code === "command_not_found") {
        this.#tools = null;
      }
      throw error;
    } finally {
      await ticket?.close();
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
  async test(tool: AiTool, options: AiModelOptions = {}): Promise<AiTestResult> {
    const { name } = AI_TOOL_INFO[tool];
    const ai = { tool, ...options };
    try {
      const status = await this.status(true);
      const {command, version: clientVersion} = aiCommand(ai, status);
      const result = await this.#tracked((signal) => this.#run(ai, command, TEST_PROMPT, false, signal));
      if (result.stopped) {
        throw new AppError("cancelled", "已停止");
      }
      const version = clientVersion ? ` ${clientVersion}` : "";
      const nameOrDefault = result.model || ai.model;
      const model = nameOrDefault ? `，模型 ${nameOrDefault}` : "（模型用它自己设置里的默认值）";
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

  async #questionPrompt(root:string,input:Question,turns:AiTurn[]):Promise<string> {
    const guide = await this.#deps.guide(root);
    if (input.context) checkBinding(this.#access(),input.context.binding);
    return askPrompt({
      mode:input.mode, guide:guide ?? undefined,
      history: turns.map((turn) => ({
        question:turn.question, quote:turn.quote?.text, answer:answerText(turn.answer),
      })),
      doc:input.doc, references:input.context?.texts, target:input.context?.target,
      quote:input.quote, question:input.question,
    });
  }

  #finishAnswer(materials:Materials | undefined, result:ToolRunResult, signal:AbortSignal) {
    // 一个字还没生成就停止的，这一轮不记（A-2）
    if (result.stopped && !result.text.trim()) throw new AppError("cancelled","已停止");
    if (!materials) return { text:result.text, change:undefined, review:undefined };
    checkBinding(this.#access(),materials.binding);
    if (materials.target && (result.stopped || signal.aborted)) throw new AppError("cancelled","已停止，原件未变");
    return this.#edits.prepare(materials,result.text);
  }

  async #answer(root:string, input:Question, conversation:ConversationFile, tool:{ai:Settings["ai"];command:string},
    signal:AbortSignal,id:string,store:ConversationStore):Promise<void> {
    const at = Date.now();
    const prompt = await this.#questionPrompt(root,input,conversation.turns);
    const result = await this.#run(tool.ai,tool.command,prompt,true,signal,input.context?.target ? undefined
      : (text) => this.#deps.emit({ type:"delta", streamId:id, text }), {
      root,id,
      onActivity: (activity) => this.#deps.emit({ type:"activity", streamId:id, activity }),
    });
    const { text,change,review } = this.#finishAnswer(input.context,result,signal);
    const turn = answerTurn(input,at,tool.ai,result,text);
    conversation.turns.push(turn);
    conversation.updatedAt = Date.now();
    await store.save(conversation);
    this.#drafts.delete(this.#draftKey(root,conversation.id));
    this.#deps.emit({ type:"done",streamId:id,result:{ kind:"ask",conversationId:conversation.id,turn,
      ...(change ? { change } : {}),...(review ? { review } : {}) } });
  }

  /**
   * 问一个问题（A-2）、划词的「问 AI」（quote）、AI 搜索（mode 为 search，A-4）：先返回流 ID 和对话 ID，回答在流里做。
   * 点名资料按指定对象读取，AI 还可经只读的 MCP 服务自己查知识库（6.4 节）。回答经 delta 流过去，完成时 done 带这一轮（用量）。
   * 对话存进提问时的仓库，AI 查的也是这个仓库
   */
  async ask(request: AskInput): Promise<AiStreamStart> {
    const input = questionInput(request);
    if (input.materials) input.context = await collect(this.#access(),input.materials,input.question);
    const tool = await this.#command(input.effort);
    const root = await this.#deps.vaultRoot();
    const store = await this.#conversations(root);
    const conversation = input.conversationId
      ? await this.#conversation(root,input.conversationId)
      : this.#newConversation(input.question || `AI 搜索：${input.quote?.text ?? ""}`);
    if (this.#busy.has(conversation.id)) {
      throw new AppError("busy","这个对话还在回答上一个问题：等它答完，或者先停止");
    }
    if (!input.conversationId) this.#drafts.set(this.#draftKey(root,conversation.id),conversation);
    this.#busy.add(conversation.id);
    try {
      const streamId = this.#start(async (signal, id) => {
        try {
          await this.#answer(root,input,conversation,tool,signal,id,store);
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
    const { ai, command } = await this.#command();
    const streamId = this.#start(async (signal, id) => {
      const result = await this.#run(ai, command, translatePrompt(source, translateTarget(source)), true, signal, (delta) =>
        this.#deps.emit({ type: "delta", streamId: id, text: delta }),
      );
      if (result.stopped) {
        throw new AppError("cancelled", "已停止");
      }
      this.#deps.emit({
        type: "done",
        streamId: id,
        result: { kind: "translate", text: result.text.trim(), usage: result.usage, tool: ai.tool, ...(result.model ? { model: result.model } : {}) },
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

  /** 复制回答（A-12）：这一轮回答的 Markdown，写法同存为文章；指向文章的链接还是相对 docs/ 的 */
  async answerMarkdown(input: { conversationId: string; turnId: string }): Promise<string> {
    const conversation = await this.#conversation(await this.#deps.vaultRoot(), input.conversationId);
    const turn = conversation.turns.find((item) => item.id === input.turnId);
    if (!turn) {
      throw new AppError("not_found", "找不到这一轮对话");
    }
    return answerMarkdown(turn);
  }

  #access():MaterialAccess {
    if (!this.#deps.materials) throw new AppError("not_configured","资料服务未接入");
    return this.#deps.materials;
  }

  apply(token:string) {
    return this.#edits.commit(this.#access(),token,false);
  }

  undo(token:string) {
    return this.#edits.commit(this.#access(),token,true);
  }

  async skill(input:{ conversationId:string;turnId:string }) {
    const conversation = await this.#conversation(await this.#deps.vaultRoot(),input.conversationId);
    const turn = conversation.turns.find(item => item.id === input.turnId);
    if (!turn) throw new AppError("not_found","找不到这一轮对话");
    return skillFrom(turn);
  }

  /** A-6 由收集箱按最终目录归档。待办内的相对文章链接以 docs/ 为基准。 */
  async article(input:{ conversationId:string;turnId?:string;title:string }):Promise<DraftInput> {
    const conversation = await this.#conversation(await this.#deps.vaultRoot(), input.conversationId);
    const title = input.title.replace(/\s+/g," ").trim() || conversation.title;
    const body = conversationMarkdown(conversation, input.turnId);
    return { id:randomUUID(), type:"article",title,body,private:true,folder:"",answer:true,
      skill:emptySkill() };
  }

  // ---- 整理建议（A-5） ----

  async organize(docPath: string): Promise<OrganizeSuggestion> {
    const { ai, command } = await this.#command();
    const root = await this.#deps.vaultRoot();
    const doc = await this.#deps.readDoc(root, docPath);
    if (doc.kind !== "article") {
      throw new AppError("bad_request", "只有文章有整理建议");
    }
    const sections = flattenSections(await this.#deps.tree(root)).filter((node) => node.path);
    const currentSection = path.posix.dirname(doc.path) === "." ? "" : path.posix.dirname(doc.path);
    const guide = await this.#deps.guide(root);
    const prompt = organizePrompt({
      ...(guide ? { guide } : {}),
      title: doc.title,
      section: currentSection,
      sections: sections.map((node) => ({ path: node.path ?? "", title: node.title })),
      body: doc.body.slice(0, ORGANIZE_BODY_CHARS),
    });
    const result = await this.#tracked((signal) => this.#run(ai, command, prompt, true, signal));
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
      tool: ai.tool,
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
