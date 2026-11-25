/**
 * AI（A-1～A-11，docs/architecture.md 第 7 节）交给界面的数据。路径都相对 docs/。
 * 接口原样的消息（含思考块）只留在主进程的对话记录里，界面拿到的是整理过的回合。
 */
import type { ErrorCode } from "./errors.ts";

/** 有哪些密钥（A-1）：对话模型（Anthropic）、向量服务（Voyage） */
export const SECRET_NAMES = ["anthropic", "voyage"] as const;
export type SecretName = (typeof SECRET_NAMES)[number];

/** 问答的范围（A-2）：整个知识库（先检索）、当前文章（整篇交给模型） */
export const AI_SCOPES = ["vault", "doc"] as const;
export type AiScope = (typeof AI_SCOPES)[number];

/** 写作辅助的动作（A-4）：前六个要先选中文字；续写、总结全文不用 */
export const ASSIST_ACTIONS = ["polish", "shorten", "expand", "translate", "summarize", "custom", "continue", "summarizeDoc"] as const;
export type AssistAction = (typeof ASSIST_ACTIONS)[number];

/** 界面上的名字 */
export const ASSIST_NAMES: Record<AssistAction, string> = {
  polish: "润色",
  shorten: "精简",
  expand: "扩写",
  translate: "翻译（中英互译）",
  summarize: "总结",
  custom: "按我的要求改…",
  continue: "续写",
  summarizeDoc: "总结全文",
};

/** 不用选中文字的动作：结果插在光标处 */
export const INSERT_ACTIONS: readonly AssistAction[] = ["continue", "summarizeDoc"];

/** 一次调用的 token 数（A-10）：输入（没走缓存的）、缓存读取、缓存写入、输出 */
export interface AiUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** 回答的一个出处（A-3）：编号从 1 数，回答里的引用标记用它 */
export interface AiSource {
  n: number;
  path: string;
  title: string;
  heading: string;
  headingNo: number;
  private: boolean;
  /** 被引用的原文（一个出处可能被引用好几处） */
  quotes: string[];
}

/** 回答里的一段文字和它引用的出处编号（A-3）：界面把 cites 画成文字后面的引用标记 */
export interface AiAnswerPart {
  text: string;
  cites: number[];
}

/** 对话里的一轮（A-2、A-3、A-10） */
export interface AiTurn {
  id: string;
  question: string;
  scope: AiScope;
  /** 范围是当前文章时，是哪一篇 */
  docPath?: string;
  /** 提问的时间（毫秒） */
  at: number;
  /** 交给模型的片段数；整个知识库范围检索不到时是 0，界面在回答前标明（A-2） */
  contextCount: number;
  answer: AiAnswerPart[];
  sources: AiSource[];
  usage: AiUsage | null;
  /** 回答的模型（被安全策略拒绝后由服务端换了模型时，是换成的那个） */
  model: string;
  /** 这一轮请求的模型：和 model 不一样时界面标出「由 X 回答」 */
  requestedModel?: string;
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

/** AI 的状态（设置的「AI」页、各入口能不能用） */
export interface AiStatus {
  model: string;
  keys: Record<SecretName, boolean>;
  /** 这里不能保存密钥时的原因（没有系统加密等） */
  secretsUnavailable: string | null;
  /** 生成过的向量：模型、片段数；没生成过是 null */
  vectors: { model: string; count: number } | null;
  /** 设置里的向量模型和已生成的不一样：要全部重新生成（A-8） */
  vectorModelChanged: boolean;
  /** 语义搜索、混合检索能不能用（有向量、填了向量服务的密钥，S-7） */
  semanticReady: boolean;
  excludePrivate: boolean;
}

/** 测试密钥的结果（A-1） */
export interface SecretTestResult {
  ok: boolean;
  message: string;
}

/** 流的事件（docs/architecture.md 4.3 节）：新增的文字、完成、出错 */
export type AiStreamEvent =
  | { type: "delta"; streamId: string; text: string }
  | { type: "done"; streamId: string; result: AiStreamResult }
  | { type: "error"; streamId: string; code: ErrorCode; message: string };

/** 完成时的结果：问答是这一轮（含引用、用量），写作辅助是替换用的文字 */
export type AiStreamResult =
  | { kind: "ask"; conversationId: string; turn: AiTurn }
  | { kind: "assist"; text: string; usage: AiUsage; model: string };

/** ai.ask、ai.assist 的返回：流 ID（事件按它对上），问答还有对话 ID */
export interface AiStreamStart {
  streamId: string;
  conversationId?: string;
}

/** 整理建议（A-5）：每项现在的值和建议的值；目录不是已有的目录时 suggested 为 null */
export interface OrganizeSuggestion {
  title: { current: string; suggested: string };
  tags: { current: string[]; suggested: string[] };
  description: { current: string; suggested: string };
  section: { current: string; suggested: string | null };
  usage: AiUsage;
}
