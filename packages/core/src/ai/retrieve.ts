import type { IndexedChunk, SearchIndex } from "../index/service.ts";

/** 问答：最多交给模型这么多个片段、这么多字 */
const MAX_CHUNKS = 8;
const MAX_CHARS = 15_000;

/** 问答交给模型的一个片段 */
export interface RetrievedChunk extends IndexedChunk {
  /** 全文检索的得分 */
  score: number;
}

/**
 * 问答的检索（A-2，docs/architecture.md 6.4 节）：按片段做全文检索，取前 8 个、总长不超过约 1.5 万字
 * （放不下的那段跳过，后面短的照样能放进来）。
 */
export async function retrieveChunks(index: Pick<SearchIndex, "retrieve">, question: string): Promise<RetrievedChunk[]> {
  const result: RetrievedChunk[] = [];
  let chars = 0;
  for (const chunk of await index.retrieve(question)) {
    if (result.length >= MAX_CHUNKS) {
      break;
    }
    if (chars + chunk.text.length > MAX_CHARS) {
      continue;
    }
    chars += chunk.text.length;
    result.push(chunk);
  }
  return result;
}
