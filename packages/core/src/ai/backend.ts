import { AI_TOOLS, type AiStatus } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import type { AiDeps, AiService } from "./service.ts";

/**
 * createCore 用的 AI 服务（docs/architecture.md 7.1 节）。和全文索引一样由外面注入：应用传 AiService
 * （从 @sololog/core/ai 引入）；MCP 不用 AI、不传，用 unavailableAi——MCP 的单文件里就没有拉起 AI 工具的代码。
 */
export type AiBackend = Pick<
  AiService,
  | "status"
  | "test"
  | "ask"
  | "apply"
  | "undo"
  | "skill"
  | "article"
  | "translate"
  | "stop"
  | "organize"
  | "conversations"
  | "conversation"
  | "deleteConversation"
  | "answerMarkdown"
  | "close"
>;

/** 建 AI 服务：core 给依赖（设置、读写文章、推事件）；MCP 服务怎么拉起（mcpServer）由应用另给 */
export type AiFactory = (deps: Omit<AiDeps, "mcpServer">) => AiBackend;

const UNAVAILABLE = "这里不能用 AI（只有应用里能用）";

/** 没有注入 AI 时：状态说三个工具都没有，其他调用报 not_configured；停止、退出什么都不做 */
export const unavailableAi: AiFactory = (deps) => {
  const fail = async (): Promise<never> => {
    throw new AppError("not_configured", UNAVAILABLE);
  };
  return {
    async status(): Promise<AiStatus> {
      return { tool: deps.settings().ai.tool, tools: AI_TOOLS.map((tool) => ({ tool, path: null, version: null, outsidePath: false, models: [] })) };
    },
    async test() {
      return { ok: false, message: UNAVAILABLE };
    },
    ask: fail,
    apply: fail,
    undo: fail,
    skill: fail,
    article: fail,
    translate: fail,
    organize: fail,
    conversations: fail,
    conversation: fail,
    deleteConversation: fail,
    answerMarkdown: fail,
    stop: () => undefined,
    close: async () => undefined,
  };
};
