import { describe, expect, it } from "vitest";
import type { SearchHit } from "../../src/contract/search.ts";
import { fuseRankings, retrieveChunks, semanticSearch } from "../../src/ai/retrieve.ts";
import type { IndexedChunk } from "../../src/index/service.ts";

function chunk(id: string, text = `片段 ${id} 的正文`, isPrivate = false): IndexedChunk {
  const docPath = id.split("#")[0] ?? id;
  return { id, path: docPath, docTitle: `标题 ${docPath}`, heading: `小节 ${id}`, headingNo: 1, text, private: isPrivate };
}

/** 假的索引：retrieve 给固定的全文结果，chunks 按 ID 从全部片段里取 */
function fakeIndex(fulltext: IndexedChunk[], all: IndexedChunk[] = fulltext, literal: SearchHit[] = []) {
  const byId = new Map(all.map((item) => [item.id, item]));
  return {
    retrieve: async () => fulltext.map((item, index) => ({ ...item, score: 10 - index })),
    chunks: async (ids: string[]) => ids.flatMap((id) => (byId.has(id) ? [byId.get(id) as IndexedChunk] : [])),
    search: async () => literal,
  };
}

describe("混合检索（A-2，docs/architecture.md 6.5 节）", () => {
  it("A-2 RRF：每个列表第 r 名得 1/(k+r)，两边都有的相加，排在前面", () => {
    const fused = fuseRankings([
      ["a", "b", "c"],
      ["c", "d"],
    ]);
    expect(fused.map((item) => item.id)).toEqual(["c", "a", "b", "d"]);
    expect(fused[0]?.score).toBeCloseTo(1 / 63 + 1 / 61);
    expect(fused[1]?.score).toBeCloseTo(1 / 61);
  });

  it("A-2 全文、语义合并；最多 8 个片段；A-9 不读私有时两边都滤掉私有片段", async () => {
    const fulltext = Array.from({ length: 10 }, (_, index) => chunk(`f${index}.md#0`));
    const secret = chunk("secret.md#0", "私有的", true);
    const index = fakeIndex([secret, ...fulltext], [secret, ...fulltext, chunk("s.md#0")]);
    const semantic = async () => ["s.md#0", "f3.md#0", "secret.md#0", "gone.md#0"];
    const all = await retrieveChunks(index, "问题", { excludePrivate: false, semantic });
    expect(all).toHaveLength(8);
    expect(all[0]?.id).toBe("secret.md#0");
    expect(all.map((item) => item.id)).toContain("s.md#0");
    const open = await retrieveChunks(index, "问题", { excludePrivate: true, semantic });
    expect(open.map((item) => item.id)).not.toContain("secret.md#0");
    // 两边都有的排第一
    expect(open[0]?.id).toBe("f3.md#0");
  });

  it("A-2 总长不超过约 1.5 万字：放不下的跳过；没有向量时只用全文；语义出错时退回全文", async () => {
    const long = Array.from({ length: 12 }, (_, index) => chunk(`l${index}.md#0`, "长".repeat(1500)));
    const capped = await retrieveChunks(fakeIndex(long), "问题", { excludePrivate: false });
    expect(capped).toHaveLength(8);
    expect(capped.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(15_000);
    const huge = [chunk("a.md#0", "长".repeat(14_000)), chunk("b.md#0", "长".repeat(2_000)), chunk("c.md#0", "短")];
    expect((await retrieveChunks(fakeIndex(huge), "问题", { excludePrivate: false })).map((item) => item.id)).toEqual(["a.md#0", "c.md#0"]);
    const warnings: string[] = [];
    const failing = await retrieveChunks(fakeIndex([chunk("a.md#0")]), "问题", {
      excludePrivate: false,
      semantic: async () => {
        throw new Error("连不上");
      },
      logger: { info: () => undefined, warn: (message) => warnings.push(message), error: () => undefined },
    });
    expect(failing.map((item) => item.id)).toEqual(["a.md#0"]);
    expect(warnings).toEqual(["语义检索失败，这次只用全文检索"]);
  });
});

describe("S-7 语义搜索", () => {
  it("S-7 字面结果和语义结果按文章合并，标出命中的方式；语义命中的小节是片段开头", async () => {
    const literal: SearchHit[] = [
      { path: "a.md", title: "A", private: false, titleHit: true, score: 5, sections: [] },
      { path: "b.md", title: "B", private: false, titleHit: false, score: 3, sections: [] },
    ];
    const chunks = [chunk("b.md#1"), chunk("c.md#0", "语".repeat(200)), chunk("c.md#2"), chunk("p.md#0", "私有", true)];
    const index = fakeIndex([], chunks, literal);
    const hits = await semanticSearch(index, "查询", async () => ["c.md#0", "b.md#1", "c.md#2", "p.md#0"], { limit: 10, excludePrivate: true });
    expect(hits.map((hit) => [hit.path, hit.match])).toEqual([
      ["b.md", "both"],
      ["a.md", "literal"],
      ["c.md", "semantic"],
    ]);
    const semanticOnly = hits.find((hit) => hit.path === "c.md");
    expect(semanticOnly?.sections).toEqual([{ heading: "小节 c.md#0", headingNo: 1, snippet: `${"语".repeat(120)}…`, ranges: [] }]);
    expect(semanticOnly?.title).toBe("标题 c.md");
  });
});
