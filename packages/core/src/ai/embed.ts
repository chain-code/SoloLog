import { VoyageAIClient, VoyageAIError, VoyageAITimeoutError } from "voyageai";
import { AppError, errorMessage } from "../contract/errors.ts";
import type { Chunk } from "../index/chunk.ts";

/** 每批最多这么多个片段、这么多字（voyage-4-large 一次最多 12 万 token；中文一个字大约一个 token，留余量） */
export const EMBED_BATCH_ITEMS = 100;
export const EMBED_BATCH_CHARS = 60_000;

export type EmbedInputType = "document" | "query";

/** 向量服务（docs/architecture.md 7.5 节）：测试换成假的 fetch */
export interface Embedder {
  readonly model: string;
  embed(texts: string[], inputType: EmbedInputType, signal?: AbortSignal): Promise<number[][]>;
}

/** Voyage 的错误 → 给人看的原因；都是 ai_error */
export function embedErrorOf(error: unknown): AppError {
  if (error instanceof AppError) {
    return error;
  }
  if (error instanceof VoyageAITimeoutError) {
    return new AppError("ai_error", "向量服务超时了，请检查网络和接口地址后重试");
  }
  if (error instanceof VoyageAIError) {
    const status = error.statusCode ?? 0;
    if (status === 401 || status === 403) {
      return new AppError("ai_error", "向量服务的密钥不对或已经失效（也可能是接口地址和密钥不配：Atlas 的密钥用 ai.mongodb.com，Voyage 控制台的用 api.voyageai.com）");
    }
    if (status === 429) {
      return new AppError("ai_error", "向量服务的请求太频繁，或者额度不够了，请稍后再试");
    }
    if (status >= 500) {
      return new AppError("ai_error", `向量服务暂时不可用（${status}），请稍后再试`);
    }
    if (status === 0) {
      return new AppError("ai_error", `连不上向量服务，请检查网络和接口地址：${error.message}`);
    }
    return new AppError("ai_error", `向量服务拒绝了请求（${status}）：${error.message}`, { status });
  }
  return new AppError("ai_error", `连不上向量服务，请检查网络和接口地址：${errorMessage(error, "未知错误")}`);
}

/**
 * Voyage 的官方 SDK（docs/architecture.md 7.5 节）：总是显式传接口地址（SDK 默认的是 api.voyageai.com）；
 * 失败重试 2 次（SDK 自带），60 秒超时。返回的向量按 index 对上输入。
 */
export function voyageEmbedder(options: { apiKey: string; baseUrl: string; model: string; fetch?: typeof fetch }): Embedder {
  const client = new VoyageAIClient({
    apiKey: options.apiKey,
    baseUrl: options.baseUrl.replace(/\/+$/, ""),
    maxRetries: 2,
    timeoutInSeconds: 60,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    model: options.model,
    async embed(texts, inputType, signal) {
      try {
        const response = await client.embed({ input: texts, model: options.model, inputType }, signal ? { abortSignal: signal } : {});
        const data = [...(response.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
        if (data.length !== texts.length || data.some((item) => !item.embedding || item.embedding.length === 0)) {
          throw new AppError("ai_error", `向量服务返回的向量数不对：送了 ${texts.length} 段，回了 ${data.length} 个`);
        }
        return data.map((item) => item.embedding ?? []);
      } catch (error) {
        throw embedErrorOf(error);
      }
    },
  };
}

/**
 * 生成一批向量；整批被拒（400：按字数估的 token 数不准，一批超了上限）时拆成两半各自再试，直到一段一批（7.5 节）。
 * 不拆的话同一批每次都失败，任务永远做不完
 */
export async function embedAll(embedder: Embedder, texts: string[], inputType: EmbedInputType, signal?: AbortSignal): Promise<number[][]> {
  try {
    return await embedder.embed(texts, inputType, signal);
  } catch (error) {
    const status = error instanceof AppError ? error.details?.status : undefined;
    if (status !== 400 || texts.length <= 1 || signal?.aborted) {
      throw error;
    }
    const middle = Math.ceil(texts.length / 2);
    const first = await embedAll(embedder, texts.slice(0, middle), inputType, signal);
    return [...first, ...(await embedAll(embedder, texts.slice(middle), inputType, signal))];
  }
}

/** 送去生成向量的文字（7.5 节）：「文章标题 › 小节标题」加空行加片段正文 */
export function embedText(chunk: Pick<Chunk, "docTitle" | "heading" | "text">): string {
  const title = chunk.heading ? `${chunk.docTitle} › ${chunk.heading}` : chunk.docTitle;
  return `${title}\n\n${chunk.text}`;
}

/** 按条数、字数分批（一个片段本身超过字数上限时单独一批，交给接口截断） */
export function embedBatches<T>(items: readonly T[], textOf: (item: T) => string): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let chars = 0;
  for (const item of items) {
    const size = textOf(item).length;
    if (current.length > 0 && (current.length >= EMBED_BATCH_ITEMS || chars + size > EMBED_BATCH_CHARS)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += size;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}
