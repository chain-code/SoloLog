import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { BetaContentBlock, BetaContentBlockParam, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import MarkdownIt from "markdown-it";
import type { AiAnswerPart, AiConversationSummary, AiConversationView, AiScope, AiSource, AiTurn, AiUsage } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import type { Logger } from "../logger.ts";
import { writeFileAtomic } from "../util/fsx.ts";
import { isPlainObject } from "../util/text.ts";

/** 一个 document 块对应的片段：在对话的 documents 里的下标就是接口给的 document_index（跨全部消息数） */
export interface StoredDocument {
  path: string;
  title: string;
  heading: string;
  headingNo: number;
  private: boolean;
  /** 片段原文的哈希（「当前文章」范围：前面给过同一篇、内容没变就不再给） */
  hash: string;
}

/** 一轮在对话记录里的样子：界面要的信息，加上这一轮的两条消息在 messages 里的位置 */
export interface StoredTurn {
  id: string;
  question: string;
  scope: AiScope;
  docPath?: string;
  at: number;
  contextCount: number;
  usage: AiUsage | null;
  model: string;
  /** 这一轮请求的模型（设置里当时的）：和回答的模型不一样，说明服务端换了模型（拒绝回退，A-2） */
  requestedModel?: string;
  stopped: boolean;
  userIndex: number;
  assistantIndex: number;
}

/**
 * 一个对话（A-11，docs/architecture.md 7.4 节）。messages 是接口原样的消息，只往后追加；
 * system 是新建对话时的提示词，这个对话一直用它（思考块和产生它的对话绑定：前缀要一字不差）。
 */
export interface ConversationFile {
  version: 1;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  system: string;
  messages: BetaMessageParam[];
  documents: StoredDocument[];
  turns: StoredTurn[];
}

const ID_PATTERN = /^[a-z0-9]{6,20}-[a-f0-9]{6}$/;
const TITLE_CHARS = 40;

export function newId(now = Date.now()): string {
  return `${now.toString(36)}-${randomBytes(3).toString("hex")}`;
}

/** 对话的标题：默认取第一个问题（A-6、A-11），太长截断 */
export function titleOf(question: string): string {
  const line = question.replace(/\s+/g, " ").trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS)}…` : line || "新对话";
}

function isConversation(value: unknown): value is ConversationFile {
  return (
    isPlainObject(value) &&
    value.version === 1 &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.system === "string" &&
    Array.isArray(value.messages) &&
    Array.isArray(value.documents) &&
    Array.isArray(value.turns)
  );
}

/**
 * 助手消息存进对话记录之前按接口的规则整理（docs/architecture.md 7.4 节），存下以后就不再动：
 * - 用户中途停止：只留非空的文字块和回退块——没写完的思考块没有签名，带回去会被拒绝；
 * - 中途换过模型（有 fallback 块）：最后一个回退块之前的思考块、redacted_thinking、tool_use、服务端工具块去掉，
 *   文字块和回退块原样留在原来的位置（接口按回退块的位置核对它前后的思考块）；
 * - 其余原样。
 */
export function assistantContentForHistory(content: readonly BetaContentBlock[], stopped: boolean): BetaContentBlockParam[] {
  const blocks = content as unknown as BetaContentBlockParam[];
  if (stopped) {
    return blocks.filter((block) => (block.type === "text" && block.text.trim() !== "") || block.type === "fallback");
  }
  const lastFallback = blocks.map((block) => block.type).lastIndexOf("fallback");
  if (lastFallback < 0) {
    return [...blocks];
  }
  return blocks.filter((block, index) => index >= lastFallback || block.type === "text" || block.type === "fallback");
}

/** 片段在出处里按哪篇、哪个小节合并：同一个片段在几轮里都给过，算一个出处 */
function sourceKey(document: StoredDocument): string {
  return `${document.path}#${document.headingNo}#${document.heading}`;
}

/** 一轮的回答文字和出处（A-3）：文字块按顺序，引用了哪些出处；出处按第一次被引用的顺序编号，带被引用的原文 */
export function answerOf(conversation: ConversationFile, turn: StoredTurn): { answer: AiAnswerPart[]; sources: AiSource[] } {
  const message = conversation.messages[turn.assistantIndex];
  const content = message && Array.isArray(message.content) ? (message.content as BetaContentBlockParam[]) : [];
  const sources = new Map<string, AiSource>();
  const answer: AiAnswerPart[] = [];
  for (const block of content) {
    if (block.type !== "text") {
      continue;
    }
    const cites: number[] = [];
    for (const citation of block.citations ?? []) {
      if (!("document_index" in citation) || typeof citation.document_index !== "number") {
        continue;
      }
      const document = conversation.documents[citation.document_index];
      if (!document) {
        continue;
      }
      const key = sourceKey(document);
      let source = sources.get(key);
      if (!source) {
        source = {
          n: sources.size + 1,
          path: document.path,
          title: document.title,
          heading: document.heading,
          headingNo: document.headingNo,
          private: document.private,
          quotes: [],
        };
        sources.set(key, source);
      }
      const quote = citation.cited_text.trim();
      if (quote && !source.quotes.includes(quote)) {
        source.quotes.push(quote);
      }
      if (!cites.includes(source.n)) {
        cites.push(source.n);
      }
    }
    answer.push({ text: block.text, cites });
  }
  return { answer, sources: [...sources.values()] };
}

export function turnView(conversation: ConversationFile, turn: StoredTurn): AiTurn {
  const { answer, sources } = answerOf(conversation, turn);
  return {
    id: turn.id,
    question: turn.question,
    scope: turn.scope,
    ...(turn.docPath !== undefined ? { docPath: turn.docPath } : {}),
    at: turn.at,
    contextCount: turn.contextCount,
    answer,
    sources,
    usage: turn.usage,
    model: turn.model,
    ...(turn.requestedModel !== undefined ? { requestedModel: turn.requestedModel } : {}),
    stopped: turn.stopped,
  };
}

export function conversationView(conversation: ConversationFile): AiConversationView {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    turns: conversation.turns.map((turn) => turnView(conversation, turn)),
  };
}

/**
 * 相对 from 目录（docs/ 下的路径）指向 to 文章的链接：每段里的 #、%、? 编码（不然「C# 笔记」会被当成锚点，S-4 按段解码）；
 * 有空格、括号时用尖括号包起来（CommonMark 认）
 */
function relativeLink(fromDir: string, to: string): string {
  const relative = path.posix.relative(fromDir || ".", to) || path.posix.basename(to);
  const link = relative
    .split("/")
    .map((segment) => segment.replace(/[%#?]/g, (char) => encodeURIComponent(char)))
    .join("/");
  return /[\s()<>]/.test(link) ? `<${link}>` : link;
}

/**
 * 存为文章的正文（A-6，7.4 节）：问题作二级标题，回答原文（引用标记写成 [1]），每轮后面列出处——
 * 指向文章的相对链接（相对新文章所在的目录）加小节名。turnId 给了就只存那一轮。
 */
/** 和阅读视图（Marko）一样认 HTML 的解析器：只用来找出代码块在哪几行 */
const blockParser = new MarkdownIt({ html: true });

/**
 * 回答存进文章之前，去掉会自己去请求地址的东西（X-6）。不然存进仓库以后，阅读视图（认 HTML、外链图片照样加载）
 * 会去请求模型给的地址，地址里能带上问题、片段。代码块、行内代码里的原样留着，别处：
 * - `<` 一律写成 `&lt;`：回答本该是 Markdown，HTML 标签（img、svg、video、带 style 的……）都只当文字显示；
 * - `![` 的感叹号转义（`\![说明](地址)` 显示成「!」加一个链接，看到的文字不变）；前面已经是奇数个反斜杠的不再转义。
 * 代码块按 markdown-it 解析出来的位置认（缩进的、反引号个数不同的都和阅读视图一样），行内代码按 CommonMark 的规则配对反引号
 */
export function withoutImages(markdown: string): string {
  const lines = markdown.split("\n");
  const inCode = new Array<boolean>(lines.length).fill(false);
  for (const token of blockParser.parse(markdown, {})) {
    if ((token.type === "fence" || token.type === "code_block") && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) {
        inCode[line] = true;
      }
    }
  }
  const result: string[] = [];
  let text: string[] = [];
  const flush = () => {
    if (text.length > 0) {
      result.push(neutralizeText(text.join("\n")));
      text = [];
    }
  };
  lines.forEach((line, index) => {
    if (inCode[index]) {
      flush();
      result.push(line);
    } else {
      text.push(line);
    }
  });
  flush();
  return result.join("\n");
}

/** 代码块以外的一段：行内代码原样，别处转义 `<` 和图片的感叹号 */
function neutralizeText(text: string): string {
  let result = "";
  let index = 0;
  let plainStart = 0;
  const escapePlain = (end: number) => {
    const plain = text.slice(plainStart, end);
    /** 前面连着几个反斜杠：奇数个说明这个字符已经转义过了 */
    const escaped = (at: number) => {
      let slashes = 0;
      for (let back = at - 1; back >= 0 && plain[back] === "\\"; back -= 1) {
        slashes += 1;
      }
      return slashes % 2 === 1;
    };
    for (let at = 0; at < plain.length; at += 1) {
      const char = plain[at] ?? "";
      if (char === "<" && !escaped(at)) {
        result += "&lt;";
        continue;
      }
      if (char === "!" && plain[at + 1] === "[" && !escaped(at)) {
        result += "\\!";
        continue;
      }
      result += char;
    }
  };
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char !== "`") {
      index += 1;
      continue;
    }
    // 行内代码：一串反引号开头，要有一样长的一串反引号收尾（CommonMark）；找不到就只是普通的反引号
    let open = index;
    while (text[open] === "`") {
      open += 1;
    }
    const length = open - index;
    let close = -1;
    for (let at = open; at < text.length; ) {
      if (text[at] !== "`") {
        at += 1;
        continue;
      }
      let end = at;
      while (text[end] === "`") {
        end += 1;
      }
      if (end - at === length) {
        close = at;
        break;
      }
      at = end;
    }
    if (close < 0) {
      index = open;
      continue;
    }
    escapePlain(index);
    result += text.slice(index, close + length);
    index = close + length;
    plainStart = index;
  }
  escapePlain(text.length);
  return result;
}

export function conversationMarkdown(conversation: ConversationFile, options: { turnId?: string; sectionPath: string }): string {
  const turns = options.turnId ? conversation.turns.filter((turn) => turn.id === options.turnId) : conversation.turns;
  if (turns.length === 0) {
    throw new AppError("not_found", "找不到这一轮对话");
  }
  return turns
    .map((turn) => {
      const { answer, sources } = answerOf(conversation, turn);
      const text = withoutImages(answer.map((part) => `${part.text}${part.cites.map((n) => `[${n}]`).join("")}`).join("").trim());
      const lines = [`## ${turn.question.replace(/\s+/g, " ").trim()}`, "", text || "（没有回答）"];
      if (sources.length > 0) {
        lines.push("", "出处：", "");
        for (const source of sources) {
          const label = source.heading ? `${source.title} › ${source.heading}` : source.title;
          lines.push(`${source.n}. [${label.replace(/[[\]]/g, "")}](${relativeLink(options.sectionPath, source.path)})`);
        }
      }
      return lines.join("\n");
    })
    .join("\n\n");
}

/**
 * 对话记录的存取（A-11，7.4 节）：<数据目录>/vaults/<仓库 ID>/conversations/<对话 ID>.json，一个对话一个文件，
 * 删除对话就是删文件。列表在内存里缓存（第一次读时扫一遍目录），改动时更新。
 */
export class ConversationStore {
  readonly #dir: string;
  readonly #logger: Logger;
  #summaries: Map<string, AiConversationSummary> | null = null;

  constructor(dir: string, logger: Logger) {
    this.#dir = dir;
    this.#logger = logger;
  }

  #file(id: string): string {
    // ID 是界面传来的：只认我们自己生成的格式，路径拼不出别的地方
    if (!ID_PATTERN.test(id)) {
      throw new AppError("bad_request", "对话 ID 不对");
    }
    return path.join(this.#dir, `${id}.json`);
  }

  async #read(file: string): Promise<ConversationFile | null> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      return isConversation(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async list(): Promise<AiConversationSummary[]> {
    if (!this.#summaries) {
      const summaries = new Map<string, AiConversationSummary>();
      const names = await fs.readdir(this.#dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith(".json")) {
          continue;
        }
        const conversation = await this.#read(path.join(this.#dir, name));
        if (conversation && ID_PATTERN.test(conversation.id)) {
          summaries.set(conversation.id, { id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt });
        } else {
          this.#logger.warn(`对话记录读不出来，跳过：${name}`);
        }
      }
      this.#summaries = summaries;
    }
    return [...this.#summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async get(id: string): Promise<ConversationFile> {
    const conversation = await this.#read(this.#file(id));
    if (!conversation) {
      throw new AppError("not_found", "找不到这个对话（可能已经删掉了）");
    }
    return conversation;
  }

  async save(conversation: ConversationFile): Promise<void> {
    await writeFileAtomic(this.#file(conversation.id), JSON.stringify(conversation));
    this.#summaries?.set(conversation.id, { id: conversation.id, title: conversation.title, updatedAt: conversation.updatedAt });
  }

  async delete(id: string): Promise<void> {
    await fs.rm(this.#file(id), { force: true });
    this.#summaries?.delete(id);
  }
}
