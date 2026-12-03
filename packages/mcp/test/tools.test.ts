import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupTempDirs, connect, makeVault } from "./helpers.ts";

afterEach(cleanupTempDirs);

const FILES = {
  "docs/chain/_index.md": "---\ntitle: 区块链\n---\n\n区块链相关的笔记。\n",
  "docs/chain/consensus.md": "---\ntitle: 共识算法\ntags: [区块链, 算法]\n---\n\n## 拜占庭容错\n\nPBFT 能容忍三分之一的恶意节点。\n",
  "docs/chain/secret.md": "---\ntitle: 私房笔记\ndraft: true\n---\n\n只给自己看的拜占庭笔记。\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\ntags: [Go]\n---\n\ngoroutine 由调度器调度。\n",
};

async function open(files: Record<string, string> = FILES, options: { readOnly?: boolean } = {}) {
  const vault = await makeVault(files);
  const session = await connect(vault, options);
  return { vault, ...session };
}

describe("M-2 工具", () => {
  it("M-2、M-4 登记六个工具；只读时只有读的四个", async () => {
    const full = await open();
    const readOnly = await open(FILES, { readOnly: true });
    try {
      expect((await full.client.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
        "create_note",
        "list_tree",
        "read_guide",
        "read_note",
        "search_notes",
        "update_note",
      ]);
      const tools = (await readOnly.client.listTools()).tools;
      expect(tools.map((tool) => tool.name).sort()).toEqual(["list_tree", "read_guide", "read_note", "search_notes"]);
      expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
      // 没登记的工具：协议层面就找不到（客户端报错），不是工具的失败结果
      await expect(readOnly.call("create_note", { dir: "chain", title: "x", body: "y" })).rejects.toThrow(/create_note/);
    } finally {
      await full.close();
      await readOnly.close();
    }
  });

  it("M-2 search_notes：标题、路径、小节、上下文、私有标记；可以限定目录、条数", async () => {
    const { call, close } = await open();
    try {
      const all = await call("search_notes", { query: "拜占庭" });
      expect(all.isError).toBe(false);
      expect(all.text).toContain("## 共识算法\n路径：chain/consensus.md");
      expect(all.text).toContain("§ 拜占庭容错");
      expect(all.text).toContain("## 私房笔记（私有）");
      expect((await call("search_notes", { query: "拜占庭", limit: 1 })).text).toContain("找到 1 篇");
      expect((await call("search_notes", { query: "goroutine", dir: "chain" })).text).toBe("「chain」目录下没有找到相关文章");
      expect((await call("search_notes", { query: "goroutine", dir: "/go/" })).text).toContain("路径：go/goroutine.md");
    } finally {
      await close();
    }
  });

  it("M-2 read_note：属性、正文、版本号，不报标签；目录页、首页写明只能读", async () => {
    const { call, close, core } = await open();
    try {
      const result = await call("read_note", { path: "chain/consensus.md" });
      const { version } = await core.vault.readDoc("chain/consensus.md");
      expect(result.text).toContain("标题：共识算法");
      // 版本号单独占到行尾
      expect(result.text).toContain(`\n版本号：${version}\n`);
      expect(result.text).toContain("把上面的版本号原样交给 update_note");
      expect(result.text).not.toContain("标签");
      expect(result.text).toContain("私有：否");
      expect(result.text).toContain("PBFT 能容忍三分之一的恶意节点。");
      expect((await call("read_note", { path: "chain/_index.md" })).text).toContain("类型：目录页（AI 工具只能读，不能改）");
      expect((await call("read_note", { path: "" })).text).toContain("路径：（首页）");
      const missing = await call("read_note", { path: "chain/没有.md" });
      expect(missing.isError).toBe(true);
      expect(missing.text).toContain("可以先用 list_tree 看看");
    } finally {
      await close();
    }
  });

  it("M-2 list_tree：目录和文章的路径、标题、私有；可以只列某个目录；没有的目录报错", async () => {
    const { call, close } = await open();
    try {
      const all = await call("list_tree");
      expect(all.text).toContain("- chain/ — 区块链");
      expect(all.text).toContain("  - chain/secret.md — 私房笔记（私有）");
      const go = await call("list_tree", { dir: "go" });
      expect(go.text).toContain("- go/goroutine.md — Go 并发");
      expect(go.text).not.toContain("chain/");
      expect((await call("list_tree", { dir: "没有这个" })).isError).toBe(true);
    } finally {
      await close();
    }
  });

});

describe("M-3 写入规则", () => {
  it("M-5 自己新建、改的文章进自己的索引（监听认出是自己写的，交给索引），之后搜得到", async () => {
    const vault = await makeVault(FILES);
    const { call, close } = await connect(vault, { watch: true });
    try {
      expect((await call("create_note", { dir: "go", title: "通道", body: "讲 channel 的 yak 用法\n" })).isError).toBe(false);
      const deadline = Date.now() + 8000;
      let found = "";
      while (Date.now() < deadline && !found.includes("go/通道.md")) {
        found = (await call("search_notes", { query: "yak" })).text;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(found).toContain("路径：go/通道.md");
    } finally {
      await close();
    }
  });

  it("M-3 create_note：文件名按标题整理，标题原样，默认私有，正文写进去", async () => {
    const { call, close, vault, core } = await open();
    try {
      const result = await call("create_note", { dir: "chain", title: "新的 想法/一", body: "## 小节\n\n新写的 zebra 内容\n" });
      expect(result.isError).toBe(false);
      expect(result.text).toContain("已新建：chain/新的-想法-一.md");
      expect(result.text).toContain("私有：是");
      const raw = await fs.readFile(path.join(vault, "docs", "chain", "新的-想法-一.md"), "utf8");
      expect(raw).toContain("draft: true");
      expect(raw).toContain("新写的 zebra 内容");
      const doc = await core.vault.readDoc("chain/新的-想法-一.md");
      expect(doc.title).toBe("新的 想法/一");
      expect(result.text).toContain(`版本号：${doc.version}`);
      const publicNote = await call("create_note", { dir: "go", title: "公开的", body: "正文\n", private: false });
      expect(publicNote.text).toContain("私有：否");
    } finally {
      await close();
    }
  });

  it("M-3 目标目录不存在、放在根层、同名已存在时拒绝，不自动建目录", async () => {
    const { call, close, vault } = await open();
    try {
      const missing = await call("create_note", { dir: "没有的目录", title: "x", body: "y" });
      expect(missing.isError).toBe(true);
      await expect(fs.stat(path.join(vault, "docs", "没有的目录"))).rejects.toThrow();
      expect((await call("create_note", { dir: "/", title: "x", body: "y" })).isError).toBe(true);
      await call("create_note", { dir: "go", title: "重名", body: "y" });
      const again = await call("create_note", { dir: "go", title: "重名", body: "y" });
      expect(again.isError).toBe(true);
      expect(again.text).toContain("这个目录里已经有同名的文章：go/重名.md");
      expect(again.text).toContain("update_note");
    } finally {
      await close();
    }
  });

  it("M-3 update_note：改正文时 front matter 保留，改属性只动对应字段；版本号对不上时拒绝，给出现在的版本号", async () => {
    const { call, close, vault, core } = await open();
    try {
      const { version } = await core.vault.readDoc("go/goroutine.md");
      const body = await call("update_note", { path: "go/goroutine.md", version, body: "改过的正文\n" });
      expect(body.isError).toBe(false);
      const raw = await fs.readFile(path.join(vault, "docs", "go", "goroutine.md"), "utf8");
      // front matter 原样留着，正文按给的换掉（原来紧跟在 front matter 后面的空行也是正文的一部分）
      expect(raw).toBe("---\ntitle: Go 并发\ntags: [Go]\n---\n改过的正文\n");
      // 拿旧的版本号再改：拒绝，告诉现在的版本号
      const stale = await call("update_note", { path: "go/goroutine.md", version, title: "不会写进去" });
      expect(stale.isError).toBe(true);
      const current = await core.vault.readDoc("go/goroutine.md");
      expect(stale.text).toMatch(new RegExp(`\\n现在的版本号：${current.version}$`));
      expect(stale.text).toContain("read_note");
      // 用新的版本号：改标题、私有，正文不动；文件里的 tags 原样留着（X-2）
      const props = await call("update_note", { path: "go/goroutine.md", version: current.version, title: "Go 的并发", private: true });
      expect(props.isError).toBe(false);
      const after = await core.vault.readDoc("go/goroutine.md");
      expect(after).toMatchObject({ title: "Go 的并发", body: "改过的正文\n" });
      expect(after.props).toMatchObject({ private: true });
      expect(await fs.readFile(path.join(vault, "docs", "go", "goroutine.md"), "utf8")).toContain("tags: [Go]");
      expect(props.text).toContain(`版本号：${after.version}`);
    } finally {
      await close();
    }
  });

  it("H1 路径写成 _INDEX.md、_Index.MD 也拦得住：读出来是目录页，改不了，文件不变（M5 核查）", async () => {
    const files = { ...FILES, "docs/收集箱/_index.md": "---\ntitle: 收集箱\ndraft: true\n---\n\n目录页正文\n" };
    const { call, close, vault } = await open(files);
    try {
      const before = await fs.readFile(path.join(vault, "docs", "收集箱", "_index.md"), "utf8");
      for (const variant of ["收集箱/_INDEX.md", "收集箱/_Index.MD"]) {
        const read = await call("read_note", { path: variant });
        if (process.platform !== "linux") {
          expect(read.text).toContain("类型：目录页");
          expect(read.text).toContain("路径：收集箱/_index.md");
        }
        const version = /版本号：(\S+)/.exec(read.text)?.[1] ?? "x";
        const result = await call("update_note", { path: variant, version, body: "被改掉", private: false });
        expect(result).toMatchObject({ isError: true, text: "只能改文章，不能改首页、目录页" });
      }
      expect(await fs.readFile(path.join(vault, "docs", "收集箱", "_index.md"), "utf8")).toBe(before);
    } finally {
      await close();
    }
  });

  it("M1 正文和属性一次写入：改属性做不了时正文也不动", async () => {
    const files = { ...FILES, "docs/go/inline.md": "---\n{title: 一行}\n---\n\n原来的正文\n" };
    const { call, close, vault, core } = await open(files);
    try {
      const file = path.join(vault, "docs", "go", "inline.md");
      const before = await fs.readFile(file, "utf8");
      const { version } = await core.vault.readDoc("go/inline.md");
      const result = await call("update_note", { path: "go/inline.md", version, body: "不该写进去\n", title: "新标题" });
      expect(result.isError).toBe(true);
      // 说清楚 AI 工具能做什么（M5 复核）
      expect(result.text).toContain("AI 工具改不了这篇的 front matter");
      expect(result.text).toContain("只改正文可以");
      expect(await fs.readFile(file, "utf8")).toBe(before);
      // 原来的版本号还能用：什么都没写
      expect((await call("update_note", { path: "go/inline.md", version, body: "只改正文\n" })).isError).toBe(false);
    } finally {
      await close();
    }
  });

  it("L3 模板里带 draft 时 private:false 照样公开；L7 只能建在目录树里的目录（不分大小写）、index 不能当标题", async () => {
    const vault = await makeVault({ ...FILES, "docs/.hidden/_index.md": "---\ntitle: 隐藏\n---\n", "docs/go/assets/x.png": "png" });
    // 文章模板里带 draft: true
    const session = await connect(vault, { settings: { articleTemplate: '---\ntitle: "{{title}}"\ndraft: true\n---\n' } });
    try {
      const { core } = session;
      const created = await session.call("create_note", { dir: "GO", title: "公开的", body: "正文\n", private: false });
      expect(created.text).toContain("已新建：go/公开的.md");
      expect(created.text).toContain("私有：否");
      expect((await core.vault.readDoc("go/公开的.md")).props.private).toBe(false);
      for (const dir of [".hidden", "go/assets", "没有"]) {
        const result = await session.call("create_note", { dir, title: "x", body: "y" });
        expect(result.isError).toBe(true);
        expect(result.text).toContain("没有这个目录");
      }
      expect((await session.call("create_note", { dir: "go", title: "index", body: "y" })).text).toContain("index 不能当文章名");
    } finally {
      await session.close();
    }
  });

  it("N2 模板写成不带引号的 title: {{title}} 时，标题里有「: 」「[」也建得了，标题原样（M5 复核）", async () => {
    const vault = await makeVault(FILES);
    const session = await connect(vault, { settings: { articleTemplate: "---\ntitle: {{title}}\n---\n" } });
    try {
      for (const title of ["Go: 并发", "[笔记] 一"]) {
        const created = await session.call("create_note", { dir: "go", title, body: "正文\n" });
        expect(created.isError, created.text).toBe(false);
        const docPath = /已新建：(.+)/.exec(created.text)?.[1] ?? "";
        expect((await session.core.vault.readDoc(docPath)).title).toBe(title);
      }
    } finally {
      await session.close();
    }
  });

  it("N5 外面刚建的目录（内存里的目录树还没有）：重扫一次就找得到（M5 复核）", async () => {
    const { call, close, vault } = await open();
    try {
      // 先让目录树进内存（测试里监听关着，相当于监听漏了事件）
      await call("list_tree");
      await fs.mkdir(path.join(vault, "docs", "新目录"));
      await fs.writeFile(path.join(vault, "docs", "新目录", "_index.md"), "---\ntitle: 新目录\n---\n");
      const created = await call("create_note", { dir: "新目录", title: "第一篇", body: "正文\n" });
      expect(created.isError, created.text).toBe(false);
      expect(created.text).toContain("已新建：新目录/第一篇.md");
    } finally {
      await close();
    }
  });

  it("L6 搜索、目录树的 dir 不分大小写；不存在的目录直接说明；L8 太长的查询被拒", async () => {
    const { call, close } = await open();
    try {
      expect((await call("search_notes", { query: "goroutine", dir: "GO" })).text).toContain("路径：go/goroutine.md");
      const missing = await call("search_notes", { query: "goroutine", dir: "没有的目录" });
      expect(missing).toMatchObject({ isError: true });
      expect(missing.text).toContain("没有这个目录：没有的目录");
      expect((await call("list_tree", { dir: "Chain" })).text).toContain("- chain/consensus.md — 共识算法");
      const tooLong = await call("search_notes", { query: "长".repeat(600) }).catch((error: unknown) => ({ isError: true, text: String(error) }));
      expect(tooLong.isError).toBe(true);
    } finally {
      await close();
    }
  });

  it("L8 目录树太大时只列目录和文章数，不超过输出的上限", async () => {
    const files: Record<string, string> = {};
    for (let section = 0; section < 30; section += 1) {
      files[`docs/s${section}/_index.md`] = `---\ntitle: 目录 ${section}\n---\n`;
      for (let doc = 0; doc < 60; doc += 1) {
        files[`docs/s${section}/a-very-long-file-name-for-testing-${doc}.md`] = `---\ntitle: 一篇标题比较长的文章，用来把目录树撑大 ${section}-${doc}\n---\n`;
      }
    }
    const { call, close } = await open(files);
    try {
      const result = await call("list_tree");
      expect(result.text.length).toBeLessThanOrEqual(21_000);
      expect(result.text).toContain("这里只列目录和各自的文章数");
      expect(result.text).toContain("- s0/ — 目录 0（60 篇）");
      expect((await call("list_tree", { dir: "s3" })).text).toContain("s3/a-very-long-file-name-for-testing-59.md");
    } finally {
      await close();
    }
  });

  it("M-2、K-6 read_guide：返回知识库约定的正文，每次现读；没有约定时说明；服务的说明要求先读约定（只读时也提）", async () => {
    const guideFile = ".harness/agent-protocol/working-agreement.md";
    const { vault, client, call, close } = await open({ ...FILES, [guideFile]: "# 知识库约定\n\n区块链的笔记放在 chain/ 下。\n" });
    const readOnly = await open(FILES, { readOnly: true });
    try {
      expect(await call("read_guide")).toEqual({ isError: false, text: "# 知识库约定\n\n区块链的笔记放在 chain/ 下。" });
      await fs.writeFile(path.join(vault, ...guideFile.split("/")), "改过的约定");
      expect((await call("read_guide")).text).toBe("改过的约定");
      expect(client.getInstructions()).toContain("新建、修改文章前先用 read_guide 读这个知识库的约定");
      const missing = await readOnly.call("read_guide");
      expect(missing.isError).toBe(false);
      expect(missing.text).toContain(`这个知识库还没有写约定（内容仓库里没有 ${guideFile}）`);
      expect(readOnly.client.getInstructions()).toContain("用 read_guide 读它的约定");
    } finally {
      await close();
      await readOnly.close();
    }
  });

  it("L10 只读时服务的说明、read_note 都不提修改", async () => {
    const { client, call, close } = await open(FILES, { readOnly: true });
    try {
      expect(client.getInstructions()).toContain("只读");
      expect(client.getInstructions()).not.toContain("update_note");
      expect((await call("read_note", { path: "go/goroutine.md" })).text).not.toContain("update_note");
    } finally {
      await close();
    }
  });

  it("M-3 不能改首页、目录页；什么都没给时说明", async () => {
    const { call, close, core } = await open();
    try {
      const section = await core.vault.readDoc("chain/_index.md");
      const result = await call("update_note", { path: "chain/_index.md", version: section.version, title: "改目录页" });
      expect(result).toMatchObject({ isError: true, text: "只能改文章，不能改首页、目录页" });
      const home = await core.vault.readDoc("");
      expect((await call("update_note", { path: "", version: home.version, body: "x" })).isError).toBe(true);
      const doc = await core.vault.readDoc("go/goroutine.md");
      expect((await call("update_note", { path: "go/goroutine.md", version: doc.version })).text).toContain("至少给一项");
    } finally {
      await close();
    }
  });
});
