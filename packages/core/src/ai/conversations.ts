import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AiConversationSummary, AiConversationView, AiTurn } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import type { Logger } from "../logger.ts";
import { writeFileAtomic } from "../util/fsx.ts";
import { isPlainObject } from "../util/text.ts";
import { mapPlainText, rebasePlainLinks } from "../vault/noteLinks.ts";

/** 对话记录的格式版本（docs/architecture.md 7.4 节）：别的版本（以前调接口时存的）跳过 */
const VERSION = 2;

/**
 * 一个对话（A-11，7.4 节）：每一轮存的就是界面看到的样子（问题、引用的那段、方式、时间、回答、用量、哪个工具答的、
 * 是否停止；以前的对话还有出处）。追问时用这些文字拼提示词（7.2 节），不存工具的原始输出。
 */
export interface ConversationFile {
  version: 2;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: AiTurn[];
}

const ID_PATTERN = /^[a-z0-9]{6,20}-[a-f0-9]{6}$/;
const TITLE_CHARS = 40;
/** 存为文章时，AI 搜索那一轮的小标题（选中的文字）最多这么多字 */
const HEADING_CHARS = 60;

export function newId(now = Date.now()): string {
  return `${now.toString(36)}-${randomBytes(3).toString("hex")}`;
}

/** 对话的标题：默认取第一个问题（AI 搜索取选中的文字，A-6、A-11），太长截断 */
export function titleOf(question: string): string {
  const line = question.replace(/\s+/g, " ").trim();
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS)}…` : line || "新对话";
}

function isConversation(value: Record<string, unknown>): value is Record<string, unknown> & ConversationFile {
  return typeof value.id === "string" && ID_PATTERN.test(value.id) && typeof value.title === "string" && Array.isArray(value.turns);
}

export function conversationView(conversation: ConversationFile): AiConversationView {
  return {
    id: conversation.id,
    title: conversation.title,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    turns: conversation.turns,
  };
}

/**
 * 相对 docs/ 指向出处文章的链接：每段里的 #、%、? 编码（不然「C# 笔记」会被当成锚点）；
 * 有空格、括号时用尖括号包起来（CommonMark 认）
 */
function sourceLink(to: string): string {
  const link = to
    .split("/")
    .map((segment) => segment.replace(/[%#?]/g, (char) => encodeURIComponent(char)))
    .join("/");
  return /[\s()<>]/.test(link) ? `<${link}>` : link;
}

/** X-6 将 HTML 和图片标记转成文字，避免阅读时自动请求模型给出的地址。代码示例保留原文。 */
export function withoutImages(markdown: string): string {
  return mapPlainText(markdown, escapeMedia);
}

function escapeMedia(plain: string): string {
  // 先消费已转义的字符对，奇数个反斜杠后的标签或图片无需再次转义。
  return plain.replace(/\\[\s\S]|<|!(?=\[)/g, token => {
    if (token === "<") return "&lt;";
    if (token === "!") return "\\!";
    return token;
  });
}

/** 存为文章时一轮的小标题：问题；AI 搜索没有问题，用选中的文字（里面的 HTML、图片和回答一样只当文字） */
function headingOf(turn: AiTurn): string {
  const text = (turn.question || `AI 搜索：${turn.quote?.text ?? ""}`).replace(/\s+/g, " ").trim();
  return withoutImages(text.length > HEADING_CHARS ? `${text.slice(0, HEADING_CHARS)}…` : text);
}

/**
 * 出处的链接文字：只当文字显示（X-6）。网上出处的标题是模型给的，里面可能有 HTML（打开文章就会去请求它的地址）；
 * 方括号、反引号、反斜杠会让后面的链接断开
 */
function linkLabel(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/[[\]`\\]/g, "")
    .replace(/</g, "&lt;")
    .trim();
}

/** 链接里有空格、括号时用尖括号包起来（CommonMark 认） */
function linkTarget(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url;
}

/** A-6、A-12 私有待办与复制回答都按 docs/ 编码文章链接，并保留引用标记和出处。 */
export function answerMarkdown(turn: AiTurn): string {
  const answer = turn.answer.map((part) => `${part.text}${part.cites.map((n) => `[${n}]`).join("")}`).join("").trim();
  // 链接先编码尖括号内的文章路径，再转义模型给出的图片和 HTML。
  const lines = [mapPlainText(answer, plain => escapeMedia(rebasePlainLinks(plain, ""))) || "（没有回答）"];
  if (turn.sources.length > 0) {
    lines.push("", "出处：", "");
    for (const source of turn.sources) {
      const label = source.heading ? `${source.title} › ${source.heading}` : source.title;
      lines.push(`${source.n}. [${linkLabel(label)}](${sourceLink(source.path)})`);
    }
  }
  if (turn.webSources.length > 0) {
    lines.push("", "网上的出处：", "");
    for (const source of turn.webSources) {
      lines.push(`- [${linkLabel(source.title)}](${linkTarget(source.url)})`);
    }
  }
  return lines.join("\n");
}

/**
 * 存为文章的正文（A-6，7.4 节）：问题作二级标题（划词引用的那段放在下面的引用块里），回答按 answerMarkdown，
 * 传入 turnId 时仅保留该轮。
 */
export function conversationMarkdown(conversation: ConversationFile, turnId?: string): string {
  const turns = turnId ? conversation.turns.filter((turn) => turn.id === turnId) : conversation.turns;
  if (turns.length === 0) {
    throw new AppError("not_found", "找不到这一轮对话");
  }
  return turns
    .map((turn) => {
      const lines = [`## ${headingOf(turn)}`, ""];
      if (turn.quote?.text.trim()) {
        lines.push(...withoutImages(turn.quote.text.trim()).split("\n").map((line) => `> ${line}`), "");
      }
      lines.push(answerMarkdown(turn));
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

  /** 读一个对话：读不出来是 null；格式不是这一版（以前调接口时存的）是 "old" */
  async #read(file: string): Promise<ConversationFile | "old" | null> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, "utf8"));
      if (!isPlainObject(parsed)) {
        return null;
      }
      if (parsed.version !== VERSION) {
        return "old";
      }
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
        if (conversation === "old") {
          this.#logger.warn(`对话记录不是这一版的格式（以前的版本存的），跳过：${name}`);
        } else if (conversation) {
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
    if (!conversation || conversation === "old") {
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
