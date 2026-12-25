import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("搜索的装配（S-1）", () => {
  it.each(["正常","关闭","切库"])("X-8 首屏先读目录，过期的索引任务不再启动（%s）", async action => {
    const vault = await makeVault({ "docs/article.md":"正文" });
    const dataDir = await tempDir("data");
    await fs.writeFile(path.join(dataDir,"settings.json"),JSON.stringify({vaultPath:vault}));
    let resume!: () => void;
    const hold = new Promise<void>(resolve => { resume = resolve; });
    const started = vi.fn();
    const open = vi.fn(async () => {});
    const original = fs.open;
    const spy = vi.spyOn(fs,"open").mockImplementation(async (file,flags,mode) => {
      if (path.basename(String(file)) === "article.md") {
        started();
        await hold;
      }
      return original(file,flags,mode);
    });
    const core = await createCore({
      dataDir, mode:action === "切库" ? "dev" : "app", logger:silentLogger, watch:false,
      searchIndex: () => ({open,update:async()=>{},search:async()=>[],
        status:async()=>({ready:false,done:0,total:0}),close:async()=>{} }),
    });
    const tree = core.vault.tree();
    try {
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
      expect(open).not.toHaveBeenCalled();
      if (action === "关闭") await core.close();
      if (action === "切库") {
        await core.settings.save({vaultPath:await makeVault({"docs/new.md":"新库"})});
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
      }
      resume();
      expect((await tree)[0]?.path).toBe("article.md");
      if (action === "切库") expect((await core.vault.tree())[0]?.path).toBe("new.md");
      if (action !== "关闭") {
        await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
        await core.vault.tree();
        expect(started).toHaveBeenCalledOnce();
      } else expect(open).not.toHaveBeenCalled();
    } finally {
      resume();
      await tree;
      spy.mockRestore();
      if (action !== "关闭") await core.close();
    }
  });

  it("X-8 MCP 连接不预读桌面目录即可启动只读索引", async () => {
    const open = vi.fn(async () => {});
    const core = await createCore({
      dataDir:await tempDir("data"), mode:"mcp", logger:silentLogger, watch:false,
      vaultPath:await makeVault({"docs/note.md":"正文"}),
      searchIndex: () => ({open,update:async()=>{},search:async()=>[],
        status:async()=>({ready:false,done:0,total:0}),close:async()=>{} }),
    });
    try {
      expect(open).toHaveBeenCalledOnce();
    } finally {
      await core.close();
    }
  });

  it("WS-06 全库重读不联网，补上漏掉的新增和等长同时间改写，原库未产生新目录", async () => {
    const vault = await makeVault({ "docs/a.md": "alpha", "docs/old.md": "已删" });
    const file = path.join(vault, "docs/a.md");
    await fs.utimes(file, 100000, 100000);
    const core = await createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, index: true, watch: false, vaultPath: vault });
    try {
      await until(() => core.search.status(), (s) => s.ready);
      expect(await core.search.fulltext("alpha")).toHaveLength(1);
      await core.vault.tree();
      const duringRefresh: IndexStatus[] = [];
      core.events.on("index.progress", (status) => duringRefresh.push(status));
      await fs.writeFile(file, "bravo");
      await fs.utimes(file, 100000, 100000);
      await fs.rename(path.join(vault, "docs/old.md"), path.join(vault, "docs/new.md"));
      const tree = await core.vault.reread();
      expect(tree.map((n) => n.path).sort()).toEqual(["a.md", "new.md"]);
      expect(await core.search.fulltext("alpha")).toHaveLength(0);
      expect(await core.search.fulltext("bravo")).toHaveLength(1);
      expect(duringRefresh.some(({ done, total }) => done < total)).toBe(false);
      expect((await fs.readdir(vault)).sort()).toEqual(["_index.md", "docs"]);
    } finally {
      await core.close();
    }
  });

  it("WS-06 刷新目录只重建所选目录的索引，当前文章可独立刷新", async () => {
    const vault = await makeVault({"docs/code/a.md":"alpha","docs/code2/b.md":"bravo"});
    const core = await createCore({dataDir:await tempDir(),mode:"test",logger:silentLogger,index:true,watch:false,vaultPath:vault});
    try {
      await until(() => core.search.status(), s => s.ready);
      await core.vault.tree();
      await fs.writeFile(path.join(vault,"docs/code/a.md"),"delta");
      await fs.writeFile(path.join(vault,"docs/code2/b.md"),"omega");
      await core.vault.reread({folder:"code"});
      expect(await core.search.fulltext("delta")).toHaveLength(1);
      expect(await core.search.fulltext("omega")).toHaveLength(0);
      await core.vault.reread({path:"code2/b.md"});
      expect(await core.search.fulltext("omega")).toHaveLength(1);
    } finally {
      await core.close();
    }
  });

  it("WS-06 索引关闭时只重读本地目录，不向未启用的服务发更新", async () => {
    const vault = await makeVault({ "docs/article.md": "正文" });
    const core = await createCore({
      dataDir: await tempDir("data"), mode: "test", logger: silentLogger,
      vaultPath: vault, index: false, watch: false,
      searchIndex: () => ({
        open: async () => { throw new Error("不应打开索引"); },
        update: async () => { throw new Error("不应更新索引"); },
        search: async () => [],
        status: async () => ({ ready: false, done: 0, total: 0 }),
        close: async () => {},
      }),
    });
    try {
      expect((await core.vault.reread()).map(node => node.path)).toEqual(["article.md"]);
    } finally {
      await core.close();
    }
  });

  it("S-1 打开内容仓库后在后台建索引，进度推出去；应用自己写的文件也进索引", async () => {
    const vault = await makeVault({
      "docs/a/_index.md": "---\ntitle: 甲目录\n---\n",
      "docs/a/one.md": "---\ntitle: 第一篇\n---\n\n讲 goroutine。\n",
    });
    const core = await createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, index: true, watch: true });
    const progress: IndexStatus[] = [];
    core.events.on("index.progress", (status) => progress.push(status));
    try {
      await core.settings.save({ vaultPath: vault });
      const ready = await until(() => core.search.status(), (status) => status.ready);
      expect(ready).toEqual({ ready: true, done: 2, total: 2 });
      expect(progress.at(-1)).toMatchObject({ ready: true });
      expect((await core.search.fulltext("goroutine")).map((hit) => hit.path)).toEqual(["a/one.md"]);

      const created = await core.vault.createDoc("a", "随手记");
      await core.vault.saveDoc(created.path, "关于 channel 的想法\n", created.version);
      const hits = await until(() => core.search.fulltext("channel"), (found) => found.length > 0);
      expect(hits.map((hit) => hit.path)).toEqual([created.path]);
    } finally {
      await core.close();
    }
  });
});
