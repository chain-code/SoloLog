import { afterEach, describe, expect, it } from "vitest";
import type { IndexStatus } from "../src/contract/search.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("搜索的装配（S-1～S-6）", () => {
  it("S-1 打开内容仓库后在后台建索引，进度推出去；应用自己写的文件也进索引；S-2 不输入时是最近打开的", async () => {
    const vault = await makeVault({
      "docs/a/_index.md": "---\ntitle: 甲目录\n---\n",
      "docs/a/one.md": "---\ntitle: 第一篇\ntags: [笔记]\n---\n\n讲 goroutine。\n",
    });
    const core = await createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, legacyFile: "none", index: true, watch: true });
    const progress: IndexStatus[] = [];
    core.events.on("index.progress", (status) => progress.push(status));
    try {
      await core.settings.save({ vaultPath: vault });
      const ready = await until(() => core.search.status(), (status) => status.ready);
      expect(ready).toEqual({ ready: true, done: 2, total: 2 });
      expect(progress.at(-1)).toMatchObject({ ready: true });
      expect((await core.search.fulltext("goroutine")).map((hit) => hit.path)).toEqual(["a/one.md"]);
      expect(await core.meta.tags()).toEqual([{ tag: "笔记", count: 1 }]);

      const { path: captured } = await core.capture.save({ title: "随手记", body: "关于 channel 的想法" });
      const hits = await until(() => core.search.fulltext("channel"), (found) => found.length > 0);
      expect(hits.map((hit) => hit.path)).toEqual([captured]);
      expect(hits[0]?.private).toBe(true);

      await core.state.opened("a/one.md");
      expect((await core.search.quickOpen("")).map((ref) => ref.path)).toEqual(["a/one.md"]);
      expect((await core.search.quickOpen("第一")).map((ref) => ref.path)).toEqual(["a/one.md"]);
    } finally {
      await core.close();
    }
  });

  it("C-5 收集箱的目录：不能跑到 docs 外面", async () => {
    const core = await createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, legacyFile: "none" });
    await core.settings.save({ inboxDir: "笔记/收集箱" });
    expect(core.settings.current().inboxDir).toBe("笔记/收集箱");
    await expect(core.settings.save({ inboxDir: "../外面" })).rejects.toMatchObject({ code: "bad_request", details: { field: "inboxDir" } });
  });
});
