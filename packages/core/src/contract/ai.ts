/**
 * AI（A-1～A-11，docs/architecture.md 第 7 节）交给界面的数据。路径都相对 docs/。
 * AI 由这台电脑上装好、登录好的命令行工具生成（7.1 节）：应用不存 AI 的密钥、不选模型。
 */
import type { ErrorCode } from "./errors.ts";

/** 三个 AI 工具（A-1）：设置里选一个 */
export const AI_TOOLS = ["claude", "codex", "dsh"] as const;
export type AiTool = (typeof AI_TOOLS)[number];

/** 工具的名字、出品方、命令（设置的「AI」页、用量里显示） */
export const AI_TOOL_INFO: Record<AiTool, { name: string; maker: string; command: string }> = {
  claude: { name: "Claude Code", maker: "Anthropic", command: "claude" },
  codex: { name: "Codex", maker: "OpenAI", command: "codex" },
  dsh: { name: "DeepSeek Harness", maker: "DeepSeek", command: "dsh" },
};

/** 问答的范围（A-2）：整个知识库（先检索）、当前文章（整篇交给 AI） */
export const AI_SCOPES = ["vault", "doc"] as const;
export type AiScope = (typeof AI_SCOPES)[number];

/** 一轮的方式（A-2、A-4）：问答（含划词的「问 AI」）、AI 搜索（要它先查知识库、再一定上网查）。两种都让工具联网（A-1） */
export const AI_MODES = ["ask", "search"] as const;
export type AiMode = (typeof AI_MODES)[number];

/** 划词的问 AI、AI 搜索、翻译最多选这么多字（A-4） */
export const MAX_SELECTION_CHARS = 20_000;

/** 一次调用的 token 数（A-10）：工具给了才有 */
export interface AiUsage {
  input: number;
  output: number;
}

/** 回答引用的知识库出处（A-3）：编号从 1 数，回答里的引用标记用它 */
export interface AiSource {
  n: number;
  path: string;
  title: string;
  heading: string;
  headingNo: number;
  private: boolean;
  /** 被引用的那个片段的原文 */
  quote: string;
}

/** 网上的出处（A-2、A-4）：回答里写的网址 */
export interface AiWebSource {
  url: string;
  title: string;
}

/** 回答里的一段文字和它引用的出处编号（A-3）：界面把 cites 画成文字后面的引用标记 */
export interface AiAnswerPart {
  text: string;
  cites: number[];
}

/** 划词的「问 AI」「AI 搜索」引用的那段（A-4） */
export interface AiQuote {
  text: string;
  /** 所在文章的标题 */
  title: string;
}

/** 对话里的一轮（A-2～A-4、A-10）；对话记录里存的也是这个样子（7.4 节） */
export interface AiTurn {
  id: string;
  /** AI 搜索时是空的 */
  question: string;
  quote?: AiQuote;
  mode: AiMode;
  scope: AiScope;
  /** 范围是当前文章时，是哪一篇 */
  docPath?: string;
  /** 提问的时间（毫秒） */
  at: number;
  /** 交给 AI 的片段数；整个知识库范围检索不到时是 0，界面在回答前标明（A-2） */
  contextCount: number;
  answer: AiAnswerPart[];
  sources: AiSource[];
  webSources: AiWebSource[];
  usage: AiUsage | null;
  /** 哪个工具答的；工具报了模型名就带上 */
  tool: AiTool;
  model?: string;
  /** 用户中途停止的：只有已经生成的部分 */
  stopped: boolean;
}

export interface AiConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
}

export interface AiConversationView extends AiConversationSummary {
  createdAt: number;
  turns: AiTurn[];
}

/** 一个工具在这台电脑上找没找到（A-1） */
export interface AiToolStatus {
  tool: AiTool;
  /** 命令的位置；没找到是 null */
  path: string | null;
  version: string | null;
  /** 不在 PATH 里、是按安装位置找到的（DeepSeek Harness） */
  outsidePath: boolean;
}

/** AI 的状态（设置的「AI」页、各入口能不能用） */
export interface AiStatus {
  /** 设置里选的工具 */
  tool: AiTool;
  tools: AiToolStatus[];
}

/** 测试工具的结果（A-1） */
export interface AiTestResult {
  ok: boolean;
  message: string;
}

/**
 * 工具的输出翻成的统一事件（docs/architecture.md 7.1 节）：各 runner 产出，AiService 消费。
 * done 是全文（工具报了模型名就带上）；error 是工具自己说的原因。
 */
export type AiToolEvent =
  | { type: "delta"; text: string }
  | { type: "usage"; usage: AiUsage }
  | { type: "done"; text: string; model?: string }
  | { type: "error"; message: string };

/** 流的事件（docs/architecture.md 4.3 节）：新增的文字、完成、出错 */
export type AiStreamEvent =
  | { type: "delta"; streamId: string; text: string }
  | { type: "done"; streamId: string; result: AiStreamResult }
  | { type: "error"; streamId: string; code: ErrorCode; message: string };

/** 完成时的结果：问答是这一轮（含引用、用量）；翻译是译文（A-4） */
export type AiStreamResult =
  | { kind: "ask"; conversationId: string; turn: AiTurn }
  | { kind: "translate"; text: string; usage: AiUsage | null; tool: AiTool; model?: string };

/** ai.ask、ai.translate 的返回：流 ID（事件按它对上）；问答还有对话 ID */
export interface AiStreamStart {
  streamId: string;
  conversationId?: string;
}

/** 整理建议（A-5）：每项现在的值和建议的值；目录不是已有的目录时 suggested 为 null */
export interface OrganizeSuggestion {
  title: { current: string; suggested: string };
  section: { current: string; suggested: string | null };
  usage: AiUsage | null;
  tool: AiTool;
}
