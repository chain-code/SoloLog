import Anthropic, {
  APIConnectionError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  NotFoundError,
  PaymentRequiredError,
  PermissionDeniedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import type { BetaMessage, BetaMessageStreamParams, BetaRawMessageStreamEvent } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { AiUsage } from "../contract/ai.ts";
import { AppError, errorMessage } from "../contract/errors.ts";

/** 服务端的拒绝回退（docs/architecture.md 7.1 节）：被安全策略拒绝时由服务端按类别换模型接着答 */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";
/** 这个模型想多少（output_config.effort）：明确写出来，换模型时行为不变 */
export const EFFORT = "medium";

/** 一次流式调用：逐个给出事件；停止时 currentMessage 是已经收到的部分 */
export interface ModelStream extends AsyncIterable<BetaRawMessageStreamEvent> {
  readonly currentMessage: BetaMessage | undefined;
  finalMessage(): Promise<BetaMessage>;
}

/**
 * 对模型的调用（docs/architecture.md 7.1 节）：真实的走官方 SDK 的 beta 接口（为了用服务端的拒绝回退）。
 * 测试给 SDK 一个假的 fetch（test/fixtures/fake-ai.ts），走真实的解析。
 */
export interface ModelApi {
  stream(params: BetaMessageStreamParams, signal: AbortSignal): ModelStream;
  /** 测试密钥（A-1）：查一下这个模型，不花额度 */
  checkModel(model: string): Promise<void>;
}

/**
 * 应用总是显式给 baseURL（docs/architecture.md 7.1、第 9 节）；不给时 SDK 会认环境变量 ANTHROPIC_BASE_URL
 */
export function anthropicApi(apiKey: string, options: { fetch?: typeof fetch; baseURL?: string } = {}): ModelApi {
  // SDK 自己会先重试 2 次（限流、服务端错误、网络错误）；代码里给了密钥，SDK 就不读环境里的凭据
  const client = new Anthropic({
    apiKey,
    maxRetries: 2,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
  });
  return {
    stream: (params, signal) => client.beta.messages.stream(params, { signal }),
    async checkModel(model) {
      await client.models.retrieve(model);
    },
  };
}

/** 接口返回的错误正文里的那句说明（没有就用 SDK 的消息） */
function apiMessage(error: APIError): string {
  const body = error.error as { error?: { message?: unknown } } | undefined;
  return typeof body?.error?.message === "string" ? body.error.message : error.message;
}

/** 错误正文里的类型（overloaded_error、api_error……）：流到一半推来的错误没有 HTTP 状态，只能看它 */
function apiErrorType(error: APIError): string {
  const body = error.error as { error?: { type?: unknown }; type?: unknown } | undefined;
  return typeof body?.error?.type === "string" ? body.error.type : typeof body?.type === "string" ? body.type : "";
}

/** SDK 的错误 → 给人看的原因（docs/architecture.md 7.1 节）；都是 ai_error */
export function aiErrorOf(error: unknown, model: string): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof AuthenticationError) {
    return new AppError("ai_error", "Anthropic 的 API 密钥不对或已经失效，请到设置的「AI」页检查");
  }
  if (error instanceof PermissionDeniedError) {
    return new AppError("ai_error", `这个密钥没有权限使用模型 ${model}：${apiMessage(error)}`);
  }
  if (error instanceof NotFoundError) {
    return new AppError("ai_error", `找不到模型 ${model}，请检查设置里的模型名`);
  }
  if (error instanceof RateLimitError) {
    return new AppError("ai_error", "请求太频繁，或者额度不够了，请稍后再试");
  }
  if (error instanceof PaymentRequiredError) {
    return new AppError("ai_error", "账户的额度不够了，请到 Anthropic 的控制台查看");
  }
  if (error instanceof BadRequestError) {
    const message = apiMessage(error);
    // 设置里换成了旧模型：effort、服务端回退这些参数它不认（A-1 允许改模型，测试密钥只查模型在不在）
    const hint = /effort|fallback/i.test(message) ? `（模型 ${model} 可能不支持应用用到的 effort、fallbacks 参数，换成 claude-opus-5-5 这类新模型试试）` : "";
    return new AppError("ai_error", `请求被拒绝：${message}${hint}`);
  }
  if (error instanceof APIConnectionError) {
    return new AppError("ai_error", "连不上 Anthropic 的服务（或者超时了），请检查网络后重试");
  }
  if (error instanceof APIError) {
    const status = error.status ?? 0;
    const type = apiErrorType(error);
    if (status >= 500 || type === "overloaded_error" || type === "api_error") {
      return new AppError("ai_error", `Anthropic 的服务暂时不可用（${status || type}），请稍后再试`);
    }
    if (type === "rate_limit_error") {
      return new AppError("ai_error", "请求太频繁，或者额度不够了，请稍后再试");
    }
    return new AppError("ai_error", status ? `调用模型失败（${status}）：${apiMessage(error)}` : `调用模型失败：${apiMessage(error)}`);
  }
  return new AppError("ai_error", errorMessage(error, "调用模型失败"));
}

/** 最终消息的 token 数（A-10）：输入（没走缓存的）、缓存读取、缓存写入、输出 */
export function usageOf(message: BetaMessage): AiUsage {
  const usage = message.usage;
  return {
    input: usage.input_tokens,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens,
  };
}

/** 一次调用的结果：完成的消息；用户停止时是已经收到的部分（一点都没收到时是 null） */
export type StreamOutcome = { stopped: false; message: BetaMessage } | { stopped: true; message: BetaMessage | null };

/**
 * 跑一次流式调用：文字的增量交给 onText（界面流式显示）；被停止（signal）时返回已经收到的部分；
 * 出错时换成 ai_error。拒绝（stop_reason 是 refusal）由调用方看最终消息判断。
 */
export async function runStream(
  api: ModelApi,
  params: BetaMessageStreamParams,
  options: { signal: AbortSignal; onText?: (text: string) => void },
): Promise<StreamOutcome> {
  const stream = api.stream(params, options.signal);
  try {
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        options.onText?.(event.delta.text);
      }
    }
    return { stopped: false, message: await stream.finalMessage() };
  } catch (error) {
    if (options.signal.aborted || error instanceof APIUserAbortError) {
      return { stopped: true, message: stream.currentMessage ?? null };
    }
    throw aiErrorOf(error, params.model);
  }
}

/** 文字块拼起来（结构化输出的 JSON、整理成 Markdown 时用） */
export function textOf(message: BetaMessage): string {
  return message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/** 被安全策略拒绝时给人看的原因（A-2）；stop_details 可能没有 */
export function refusalError(message: BetaMessage): AppError {
  const details = message.stop_details as { explanation?: string | null; category?: string | null } | null | undefined;
  const reason = details?.explanation?.trim();
  return new AppError("ai_refused", reason ? `模型拒绝回答：${reason}` : "模型拒绝回答这个请求（被安全策略拦下），换个问法试试");
}
