import type { SearchHit, SemanticHit } from "../contract/search.ts";
import type { IndexedChunk, SearchIndex } from "../index/service.ts";
import type { Logger } from "../logger.ts";

/** 倒数排名融合的常数（docs/architecture.md 6.5 节） */
export const RRF_K = 60;
/** 问答：全文、语义各取这么多个片段 */
const PER_LIST = 20;
/** 问答：融合后最多交给模型这么多个片段、这么多字 */
const MAX_CHUNKS = 8;
const MAX_CHARS = 15_000;

/** 问答交给模型的一个片段 */
export interface RetrievedChunk extends IndexedChunk {
  /** 融合后的得分 */
  score: number;
}

/**
 * 倒数排名融合（RRF）：每个列表里排第 r 名（从 1 数）得 1 / (k + r)，同一个 ID 在几个列表里的得分相加，按总分排。
 * 同分时先出现的在前。
 */
export function fuseRankings(lists: ReadonlyArray<readonly string[]>, k = RRF_K): Array<{ id: string; score: number }> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
  }
  return [...scores.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}

/** 语义检索：按问题的意思找到的片段 ID，最像的在前（ai/semantic 里生成查询向量、在向量里找） */
export type SemanticSearch = (query: string, limit: number) => Promise<string[]>;

export interface RetrieveOptions {
  /** A-9：AI 不读取私有文章 */
  excludePrivate: boolean;
  /** 没有向量、没填向量服务的密钥时不给（只用全文） */
  semantic?: SemanticSearch | undefined;
  logger?: Logger;
}

/**
 * 问答的混合检索（A-2，docs/architecture.md 6.5 节）：全文、语义各取前 20 个片段，用 RRF 合并，
 * 取前 8 个、总长不超过约 1.5 万字。没有向量时只用全文；语义那边出错（连不上等）时记一条日志，退回只用全文。
 * A-9 打开时两边都滤掉私有片段。
 */
export async function retrieveChunks(
  index: Pick<SearchIndex, "retrieve" | "chunks">,
  question: string,
  options: RetrieveOptions,
): Promise<RetrievedChunk[]> {
  const allowed = (chunk: IndexedChunk) => !(options.excludePrivate && chunk.private);
  const fulltext = (await index.retrieve(question, PER_LIST)).filter(allowed);
  let semantic: IndexedChunk[] = [];
  if (options.semantic) {
    try {
      semantic = (await index.chunks(await options.semantic(question, PER_LIST))).filter(allowed);
    } catch (error) {
      options.logger?.warn("语义检索失败，这次只用全文检索", error);
    }
  }
  const byId = new Map<string, IndexedChunk>([...fulltext, ...semantic].map((chunk) => [chunk.id, chunk]));
  const fused = fuseRankings([fulltext.map((chunk) => chunk.id), semantic.map((chunk) => chunk.id)]);
  const result: RetrievedChunk[] = [];
  let chars = 0;
  for (const { id, score } of fused) {
    const chunk = byId.get(id);
    if (!chunk || result.length >= MAX_CHUNKS) {
      continue;
    }
    if (chars + chunk.text.length > MAX_CHARS) {
      continue;
    }
    chars += chunk.text.length;
    result.push({ ...chunk, score });
  }
  return result;
}

/** 语义命中的片段做成搜索结果里的一个小节：开头一段，没有高亮 */
function sectionOf(chunk: IndexedChunk): SearchHit["sections"][number] {
  const snippet = chunk.text.length > 120 ? `${chunk.text.slice(0, 120)}…` : chunk.text;
  return { heading: chunk.heading, headingNo: chunk.headingNo, snippet, ranges: [] };
}

/**
 * 打开「语义」开关后的搜索（S-7）：字面结果（全文搜索，按文章）和语义结果（按片段找、再按文章合并，取每篇最像的片段）
 * 用 RRF 合并，标出是字面命中、语义命中还是都有。
 */
export async function semanticSearch(
  index: Pick<SearchIndex, "search" | "chunks">,
  query: string,
  semantic: SemanticSearch,
  options: { limit: number; excludePrivate: boolean },
): Promise<SemanticHit[]> {
  const literal = await index.search(query, options.limit);
  const chunks = (await index.chunks(await semantic(query, options.limit * 3))).filter(
    (chunk) => !(options.excludePrivate && chunk.private),
  );
  // 语义结果按文章合并：每篇取最像的一个片段，文章的名次按它第一次出现的位置
  const bestChunk = new Map<string, IndexedChunk>();
  for (const chunk of chunks) {
    if (!bestChunk.has(chunk.path)) {
      bestChunk.set(chunk.path, chunk);
    }
  }
  const literalByPath = new Map(literal.map((hit) => [hit.path, hit]));
  const fused = fuseRankings([literal.map((hit) => hit.path), [...bestChunk.keys()]]);
  return fused.slice(0, options.limit).flatMap(({ id: docPath, score }): SemanticHit[] => {
    const hit = literalByPath.get(docPath);
    const chunk = bestChunk.get(docPath);
    if (hit) {
      return [{ ...hit, score, match: chunk ? "both" : "literal" }];
    }
    if (!chunk) {
      return [];
    }
    return [
      {
        path: chunk.path,
        title: chunk.docTitle,
        private: chunk.private,
        titleHit: false,
        score,
        sections: [sectionOf(chunk)],
        match: "semantic",
      },
    ];
  });
}
