import { describe, expect, it } from "vitest";
import { retrieveChunks } from "../../src/ai/retrieve.ts";
import type { IndexedChunk } from "../../src/index/service.ts";

function chunk(id: string, text = `片段 ${id} 的正文`, isPrivate = false): IndexedChunk {
  const docPath = id.split("#")[0] ?? id;
  return { id, path: docPath, docTitle: `标题 ${docPath}`, heading: `小节 ${id}`, headingNo: 1, text, private: isPrivate };
}

/** 假的索引：retrieve 给固定的全文结果 */
function fakeIndex(fulltext: IndexedChunk[]) {
  return { retrieve: async () => fulltext.map((item, index) => ({ ...item, score: 10 - index })) };
}

describe("问答的检索（A-2，docs/architecture.md 6.4 节）", () => {
  it("A-2 按全文检索的顺序取，最多 8 个片段；私有的片段照样能交给 AI", async () => {
    const fulltext = [chunk("secret.md#0", "私有的", true), ...Array.from({ length: 10 }, (_, index) => chunk(`f${index}.md#0`))];
    const result = await retrieveChunks(fakeIndex(fulltext), "问题");
    expect(result).toHaveLength(8);
    expect(result.map((item) => item.id)).toEqual(fulltext.slice(0, 8).map((item) => item.id));
    expect(result[0]?.private).toBe(true);
  });

  it("A-2 总长不超过约 1.5 万字：放不下的跳过", async () => {
    const long = Array.from({ length: 12 }, (_, index) => chunk(`l${index}.md#0`, "长".repeat(1500)));
    const capped = await retrieveChunks(fakeIndex(long), "问题");
    expect(capped).toHaveLength(8);
    expect(capped.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(15_000);
    const huge = [chunk("a.md#0", "长".repeat(14_000)), chunk("b.md#0", "长".repeat(2_000)), chunk("c.md#0", "短")];
    expect((await retrieveChunks(fakeIndex(huge), "问题")).map((item) => item.id)).toEqual(["a.md#0", "c.md#0"]);
  });
});
