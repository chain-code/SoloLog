import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore } from "../src/context.ts";
import { SearchService } from "../src/index/service.ts";
import { silentLogger } from "../src/logger.ts";
import { vaultId } from "../src/settings/state.ts";
import { vaultLockBase } from "../src/util/vaultLock.ts";
import { initFormat } from "../src/vault/format.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

const article = "a/doc.md";

/** 让真实索引算完旧命中，挂起这一次回复，模拟等待搜索线程。 */
async function pendingSearch(mode: "test" | "mcp" = "test") {
  const root = await makeVault({
    ["docs/" + article]: "---\ntitle: 旧标题\n---\n正文",
    "docs/a/other.md": "---\ntitle: 旧标题二\n---\n正文",
  });
  const sourceId = await initFormat(root, () => {});
  const dataDir = await tempDir("search");
  await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({ vaultPath: root }));
  let index!: SearchService;
  const core = await createCore({
    mode, dataDir, index: true, watch: false, logger: silentLogger,
    searchIndex: onProgress => {
      index = new SearchService({ dataDir, onProgress, writeCache: false });
      return index;
    },
  });
  await vi.waitFor(async () => expect((await index.status()).ready).toBe(true));
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  const search = index.search.bind(index);
  let found!: (paths: string[]) => void;
  const started = new Promise<string[]>(resolve => { found = resolve; });
  vi.spyOn(index, "search").mockImplementationOnce(async (...args) => {
    const hits = await search(...args);
    found(hits.map(hit => hit.path));
    await hold;
    return hits;
  });
  const result = core.search.fulltext("旧标题", 1, { dir: "a", allowedPaths: [article] });
  expect(await Promise.race([result, started])).toEqual([article]);
  return { root, sourceId, core, index, result, resume };
}

it("S-1 未绑定仓库或尚未打开对应索引时不查询旧库", async () => {
  const dataDir = await tempDir("search");
  const index = new SearchService({ dataDir, writeCache: false });
  await index.open(await makeVault({ "docs/old.md": "旧标题" }));
  const search = vi.spyOn(index, "search");
  const core = await createCore({ mode: "test", dataDir, index: false, searchIndex: () => index, logger: silentLogger });
  try {
    expect(await core.search.fulltext("旧标题")).toEqual([]);
    await core.settings.save({ vaultPath: await makeVault() });
    expect(await core.search.fulltext("旧标题")).toEqual([]);
    expect(search).not.toHaveBeenCalled();
  } finally {
    await core.close();
  }
});

it("S-1 等待索引时同库文章可先读完，保留授权路径内的命中", async () => {
  const { core, result, resume } = await pendingSearch();
  try {
    const read = core.vault.readDoc(article);
    await vi.waitFor(async () => expect((await read).title).toBe("旧标题"), { timeout: 2000 });
    resume();
    expect(await result).toMatchObject([{ path: article, title: "旧标题" }]);
  } finally {
    resume();
    await core.close();
  }
});

it.each(["保存", "重读", "索引更新", "切库", "换源", "关闭"])("S-1 等待搜索时发生%s，不能返回原命中", async action => {
  const { core, root, index, result, resume } = await pendingSearch();
  try {
    if (action === "保存") {
      const change = core.vault.readDoc(article).then(doc => core.vault.setDocProps(article, { private: true }, doc.version));
      await vi.waitFor(async () => expect((await change).version).toBeTruthy(), { timeout: 2000 });
    }
    if (action === "索引更新" || action === "重读") {
      await fs.writeFile(path.join(root, "docs", article), "另一篇");
    }
    if (action === "索引更新") await index.update({ changed: [article], removed: [], bulk: false });
    if (action === "重读") {
      const refresh = core.vault.reread();
      await vi.waitFor(async () => expect((await refresh).length).toBeGreaterThan(0), { timeout: 2000 });
    }
    if (action === "切库") await core.settings.save({ vaultPath: await makeVault() });
    if (action === "换源") {
      await fs.writeFile(path.join(root, ".solobase", "format.json"), JSON.stringify({ version: 1, sourceId: randomUUID() }));
    }
    if (action === "关闭") await core.close();
    resume();
    expect(await result).toEqual([]);
    if (action === "重读" || action === "索引更新") {
      expect(await core.search.fulltext("另一篇")).toMatchObject([{ path: article }]);
    }
  } finally {
    resume();
    if (action !== "关闭") await core.close();
  }
});

it.each(["test", "mcp"] as const)("IN-02 %s 等待搜索时出现未完成事务，桌面恢复并丢弃命中，外部端仍拒绝", async mode => {
  const { core, root, result, resume, sourceId } = await pendingSearch(mode);
  const journal = vaultLockBase(await vaultId(root)) + ".archive.json";
  try {
    await fs.writeFile(journal, JSON.stringify({
      sourceId, id: randomUUID(), created: 0, planned: [{ key: "docs/a/new.md", digest: "0".repeat(64) }], retire: [],
    }));
    resume();
    if (mode === "mcp") {
      await expect(result).rejects.toMatchObject({ code: "busy" });
      expect((await fs.stat(journal)).isFile()).toBe(true);
    } else {
      expect(await result).toEqual([]);
      await expect(fs.stat(journal)).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    resume();
    await core.close();
    await fs.rm(journal, { force: true });
  }
});
