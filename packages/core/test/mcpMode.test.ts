import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

/** 数据目录里现在有的文件（相对路径，排好序） */
async function filesIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

async function waitReady(core: Awaited<ReturnType<typeof createCore>>): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if ((await core.search.status()).ready) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("索引一直没建好");
}

describe("MCP 模式不写数据目录（M-1，M5 核查）", () => {
  it("M-1 设置里的路径不规范、--vault 另给了仓库时都只在内存里；建索引、读文章、写文章后数据目录里还是只有原来的文件", async () => {
    const vault = await makeVault({ "docs/a/_index.md": "---\ntitle: A\n---\n", "docs/a/b.md": "---\ntitle: B\n---\n\n正文 goroutine\n" });
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n" });
    const dataDir = await tempDir("data");
    // 设置里存的路径带多余的 ..（规范后会变）
    const messy = path.join(vault, "docs", "..");
    const settingsText = `${JSON.stringify({ vaultPath: messy, legacyImported: true })}\n`;
    await fs.writeFile(path.join(dataDir, "settings.json"), settingsText);

    const core = await createCore({ dataDir, mode: "mcp", logger: silentLogger, watch: false, index: true });
    expect((await core.vault.status()).path).toBe(await fs.realpath(vault));
    await waitReady(core);
    expect((await core.search.fulltext("goroutine")).map((hit) => hit.path)).toEqual(["a/b.md"]);
    await core.state.get();
    const doc = await core.vault.readDoc("a/b.md");
    await core.vault.updateDoc("a/b.md", { body: "改过\n" }, doc.version);
    await expect(core.settings.save({ vaultName: "x" })).rejects.toThrow("MCP 服务不能改应用的设置");
    await core.close();
    expect(await filesIn(dataDir)).toEqual(["settings.json"]);
    expect(await fs.readFile(path.join(dataDir, "settings.json"), "utf8")).toBe(settingsText);

    // --vault 优先于设置里的仓库，不写进设置
    const overridden = await createCore({ dataDir, mode: "mcp", logger: silentLogger, watch: false, index: false, vaultPath: other });
    expect((await overridden.vault.status()).path).toBe(await fs.realpath(other));
    await overridden.close();
    expect(await fs.readFile(path.join(dataDir, "settings.json"), "utf8")).toBe(settingsText);
  });

  it("L4 设置文件不是合法的 JSON 时只记日志，不另存备份", async () => {
    const dataDir = await tempDir("data");
    await fs.writeFile(path.join(dataDir, "settings.json"), "{ 坏了");
    const warnings: string[] = [];
    const logger = { ...silentLogger, warn: (message: string) => warnings.push(message) };
    const core = await createCore({ dataDir, mode: "mcp", logger, watch: false, index: false });
    await core.close();
    expect(await filesIn(dataDir)).toEqual(["settings.json"]);
    expect(warnings.some((message) => message.includes("不是合法的 JSON"))).toBe(true);
  });
});

describe("和应用并存：写锁（M-5，M5 核查 L1）", () => {
  it("M-5 同一个进程里的两个 core 带同一个版本号同时保存同一篇：一个成功，另一个报版本号已变（真正跨进程的见 mcp 的 stdio 测试、util/vaultLock 的测试）", async () => {
    const vault = await makeVault({ "docs/a/_index.md": "---\ntitle: A\n---\n", "docs/a/b.md": "---\ntitle: B\n---\n\n原来\n" });
    const first = await createCore({ dataDir: await tempDir("data"), mode: "mcp", logger: silentLogger, watch: false, index: false, vaultPath: vault });
    const second = await createCore({ dataDir: await tempDir("data"), mode: "mcp", logger: silentLogger, watch: false, index: false, vaultPath: vault });
    try {
      for (let round = 0; round < 10; round += 1) {
        const { version } = await first.vault.readDoc("a/b.md");
        const results = await Promise.allSettled([
          first.vault.saveDoc("a/b.md", `第一个 ${round}\n`, version),
          second.vault.updateDoc("a/b.md", { body: `第二个 ${round}\n` }, version),
        ]);
        const ok = results.filter((result) => result.status === "fulfilled");
        expect(ok).toHaveLength(1);
        const rejected = results.find((result) => result.status === "rejected");
        expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject({ code: "conflict" });
      }
    } finally {
      await first.close();
      await second.close();
    }
  });

  it("M-5 同时新建同名的文章：一个成功，另一个报已有同名文章（带路径）", async () => {
    const vault = await makeVault({ "docs/a/_index.md": "---\ntitle: A\n---\n" });
    const first = await createCore({ dataDir: await tempDir("data"), mode: "mcp", logger: silentLogger, watch: false, index: false, vaultPath: vault });
    const second = await createCore({ dataDir: await tempDir("data"), mode: "mcp", logger: silentLogger, watch: false, index: false, vaultPath: vault });
    try {
      for (let round = 0; round < 5; round += 1) {
        const name = `同名 ${round}`;
        const results = await Promise.allSettled([
          first.vault.createDoc("a", name, { title: name, body: "一\n", private: true }),
          second.vault.createDoc("a", name, { title: name, body: "二\n", private: true }),
        ]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        const rejected = results.find((result) => result.status === "rejected");
        expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject({ code: "conflict", details: { path: `a/同名-${round}.md` } });
      }
    } finally {
      await first.close();
      await second.close();
    }
  });
});

describe("M-2 搜索限定目录（M5 核查 M2）", () => {
  it("M-2 目录在排序、截断之前筛：目录外命中再多，目录里的也不会被挤掉", async () => {
    const files: Record<string, string> = { "docs/in/_index.md": "---\ntitle: 里面\n---\n", "docs/out/_index.md": "---\ntitle: 外面\n---\n" };
    for (let index = 0; index < 30; index += 1) {
      files[`docs/out/o${index}.md`] = `---\ntitle: 外面 ${index}\n---\n\n共识 共识 共识 共识\n`;
    }
    files["docs/in/i.md"] = "---\ntitle: 里面的\n---\n\n很长的一段话，最后才提到一次共识。\n";
    const vault = await makeVault(files);
    const core = await createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, watch: false, index: true, vaultPath: vault });
    try {
      await waitReady(core);
      expect((await core.search.fulltext("共识", 5)).map((hit) => hit.path)).not.toContain("in/i.md");
      expect((await core.search.fulltext("共识", 5, { dir: "in" })).map((hit) => hit.path)).toEqual(["in/i.md"]);
      expect(await core.search.fulltext("共识", 5, { dir: "in/" })).toHaveLength(1);
    } finally {
      await core.close();
    }
  });
});
