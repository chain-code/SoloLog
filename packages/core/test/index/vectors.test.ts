import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type VectorEntry, VectorStore } from "../../src/index/vectors.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

function entry(id: string, hash = `h-${id}`, isPrivate = false): VectorEntry {
  return { id, path: id.split("#")[0] ?? id, hash, private: isPrivate };
}

describe("向量的存储与相似度（S-7、A-8，docs/architecture.md 6.4 节）", () => {
  it("A-8 写盘、重新载入后一样；按点积排，私有的可以滤掉", async () => {
    const dir = await tempDir("vectors");
    const store = new VectorStore();
    await store.open(dir);
    expect(store.info()).toBeNull();
    store.upsert("voyage-4-large", [
      { entry: entry("a.md#0"), vector: [1, 0, 0] },
      { entry: entry("b.md#0", "h-b", true), vector: [0, 2, 0] },
      { entry: entry("c.md#0"), vector: [1, 1, 0] },
    ]);
    await store.save();

    const again = new VectorStore();
    await again.open(dir);
    expect(again.info()).toEqual({ model: "voyage-4-large", dims: 3, count: 3 });
    const hits = again.search([0, 1, 0], 3);
    expect(hits.map((hit) => hit.entry.id)).toEqual(["b.md#0", "c.md#0", "a.md#0"]);
    expect(hits[0]?.score).toBeCloseTo(1);
    expect(hits[1]?.score).toBeCloseTo(Math.SQRT1_2);
    expect(again.search([0, 1, 0], 3, (item) => !item.private).map((hit) => hit.entry.id)).toEqual(["c.md#0", "a.md#0"]);
    expect(again.search([0, 1, 0], 1)).toHaveLength(1);
    // 维数对不上的查询不算
    expect(again.search([1, 0], 3)).toEqual([]);
  });

  it("A-8 增量：新的、变了的要生成；删了的、变了的旧记录要删；不读私有时私有的不生成、已有的删掉", async () => {
    const store = new VectorStore();
    await store.open(await tempDir("vectors"));
    store.upsert("m", [
      { entry: entry("a.md#0", "h1"), vector: [1, 0] },
      { entry: entry("b.md#0", "h2"), vector: [0, 1] },
      { entry: entry("p.md#0", "h3", true), vector: [1, 1] },
    ]);
    const current = [
      { id: "a.md#0", hash: "h1", private: false },
      { id: "b.md#0", hash: "h2-changed", private: false },
      { id: "n.md#0", hash: "h4", private: false },
      { id: "p.md#0", hash: "h3", private: true },
    ];
    expect(store.plan(current, { excludePrivate: false })).toEqual({ missing: ["b.md#0", "n.md#0"], stale: ["b.md#0"], relabeled: 0 });
    expect(store.plan(current, { excludePrivate: true })).toEqual({ missing: ["b.md#0", "n.md#0"], stale: ["b.md#0", "p.md#0"], relabeled: 0 });
    // 文章删了
    expect(store.plan([{ id: "a.md#0", hash: "h1", private: false }], { excludePrivate: false }).stale).toEqual(["b.md#0", "p.md#0"]);
  });

  it("A-9 只改了私有标记、内容没变：不重新生成，记录跟着改", async () => {
    const store = new VectorStore();
    await store.open(await tempDir("vectors"));
    store.upsert("m", [{ entry: entry("a.md#0", "h1"), vector: [1, 0] }]);
    expect(store.plan([{ id: "a.md#0", hash: "h1", private: true }], { excludePrivate: false })).toEqual({ missing: [], stale: [], relabeled: 1 });
    expect(store.search([1, 0], 1, (item) => !item.private)).toEqual([]);
  });

  it("A-8 换了模型、维数不一致时拒绝，要先清空；删光了文件也删掉", async () => {
    const dir = await tempDir("vectors");
    const store = new VectorStore();
    await store.open(dir);
    store.upsert("m1", [{ entry: entry("a.md#0"), vector: [1, 0] }]);
    expect(() => store.upsert("m2", [{ entry: entry("b.md#0"), vector: [1, 0] }])).toThrow(/向量模型不一致/);
    expect(() => store.upsert("m1", [{ entry: entry("b.md#0"), vector: [1, 0, 0] }])).toThrow(/维数不一致/);
    await store.save();
    await store.clear();
    expect(store.info()).toBeNull();
    await expect(fs.readdir(dir)).resolves.toEqual([]);
    store.upsert("m2", [{ entry: entry("b.md#0"), vector: [0, 1, 0] }]);
    store.remove(["b.md#0"]);
    expect(store.info()).toBeNull();
    await store.save();
    await expect(fs.readdir(dir)).resolves.toEqual([]);
  });

  it("A-8 同一个 ID 再放一次是替换；文件被截断、格式不对时当作没有", async () => {
    const dir = await tempDir("vectors");
    const store = new VectorStore();
    await store.open(dir);
    store.upsert("m", [{ entry: entry("a.md#0", "h1"), vector: [1, 0] }]);
    store.upsert("m", [{ entry: entry("a.md#0", "h2"), vector: [0, 3] }]);
    expect(store.info()?.count).toBe(1);
    expect(store.search([0, 1], 1)[0]?.entry.hash).toBe("h2");
    await store.save();
    const vectors = path.join(dir, "vectors.f32");
    await fs.writeFile(vectors, (await fs.readFile(vectors)).subarray(0, 4));
    const broken = new VectorStore();
    await broken.open(dir);
    expect(broken.info()).toBeNull();
    await fs.writeFile(path.join(dir, "chunks.json"), "{ 不是 JSON");
    await broken.open(dir);
    expect(broken.info()).toBeNull();
  });

  it("A-8 写完向量文件、没写完记录就断了（条数一样、顺序变了）：按哈希认出来，当作没有，不会让记录配上别的片段的向量", async () => {
    const dir = await tempDir("vectors");
    const store = new VectorStore();
    await store.open(dir);
    store.upsert("m", [
      { entry: entry("a.md#1", "h1"), vector: [1, 0, 0] },
      { entry: entry("a.md#2", "h2"), vector: [0, 1, 0] },
      { entry: entry("a.md#3", "h3"), vector: [0, 0, 1] },
    ]);
    await store.save();
    const oldIndex = await fs.readFile(path.join(dir, "chunks.json"));
    // 改一个片段：先删再放，条数不变、顺序变了；只把向量文件写完
    store.remove(["a.md#1"]);
    store.upsert("m", [{ entry: entry("a.md#1", "h1-new"), vector: [1, 1, 0] }]);
    await store.save();
    await fs.writeFile(path.join(dir, "chunks.json"), oldIndex);
    const reopened = new VectorStore();
    await reopened.open(dir);
    expect(reopened.info()).toBeNull();
  });

  it("A-8 目录改名、文章移动以后（ID 变了、内容没变）按哈希找到已有的向量，模型不一样时不给", async () => {
    const store = new VectorStore();
    await store.open(await tempDir("vectors"));
    store.upsert("m", [
      { entry: entry("old/a.md#0", "ha"), vector: [1, 0] },
      { entry: entry("old/b.md#0", "hb"), vector: [0, 1] },
    ]);
    const found = store.vectorsWithHashes("m", ["ha", "hx"]);
    expect([...found.keys()]).toEqual(["ha"]);
    expect([...(found.get("ha") ?? [])]).toEqual([1, 0]);
    expect(store.vectorsWithHashes("other-model", ["ha"]).size).toBe(0);
  });
});
