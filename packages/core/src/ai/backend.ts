import type { AiStatus } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import type { AiDeps, AiService } from "./service.ts";

/**
 * createCore 用的 AI 服务（docs/architecture.md 7.1 节）。和全文索引一样由外面注入：应用传 AiService（带两个 SDK，
 * 从 @sololog/core/ai 引入）；MCP 不用 AI、不传，用 unavailableAi——MCP 的单文件里就没有 AI 的代码和 SDK。
 */
export type AiBackend = Pick<
  AiService,
  | "status"
  | "setSecret"
  | "clearSecret"
  | "testSecret"
  | "ask"
  | "assist"
  | "stop"
  | "organize"
  | "conversations"
  | "conversation"
  | "deleteConversation"
  | "saveAsDoc"
  | "semantic"
  | "runEmbedJob"
  | "scheduleEmbedUpdate"
  | "vaultChanged"
  | "close"
>;

/** 建 AI 服务：core 给依赖（设置、密钥、索引、读写文章、推事件） */
export type AiFactory = (deps: AiDeps) => AiBackend;

const UNAVAILABLE = "这里不能用 AI（只有应用里能用）";

/** 没有注入 AI 时：状态说不能用，其他调用报 not_configured；停止、补向量、退出什么都不做 */
export const unavailableAi: AiFactory = (deps) => {
  const fail = async (): Promise<never> => {
    throw new AppError("not_configured", UNAVAILABLE);
  };
  return {
    async status(): Promise<AiStatus> {
      const settings = deps.settings();
      return {
        model: settings.ai.model,
        keys: await deps.secrets.status(),
        secretsUnavailable: UNAVAILABLE,
        vectors: null,
        vectorModelChanged: false,
        semanticReady: false,
        excludePrivate: settings.ai.excludePrivate,
      };
    },
    setSecret: fail,
    clearSecret: fail,
    testSecret: fail,
    ask: fail,
    assist: fail,
    organize: fail,
    conversations: fail,
    conversation: fail,
    deleteConversation: fail,
    saveAsDoc: fail,
    semantic: fail,
    runEmbedJob: fail,
    stop: () => undefined,
    scheduleEmbedUpdate: () => undefined,
    vaultChanged: () => undefined,
    close: async () => undefined,
  };
};
