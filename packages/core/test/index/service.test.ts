import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IndexStatus } from "../../src/contract/search.ts";
import { resolveDocLink } from "../../src/index/chunk.ts";
import { makeSnippet, SearchService } from "../../src/index/service.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

const FILES: Record<string, string> = {
  "docs/chain/_index.md": "---\ntitle: 区块链\n---\n\n区块链相关的笔记。\n",
  "docs/chain/consensus.md": [
    "---",
    "title: 共识算法",
    "tags: [区块链, 算法]",
    "---",
    "",
    "## 拜占庭容错",
    "",
    "PBFT 是一种拜占庭容错的共识算法，能容忍三分之一的恶意节点。",
    "",
    "## 工作量证明",
    "",
    "比特币用的是工作量证明（PoW）。参考 [以太坊](eth.md)。",
    "",
  ].join("\n"),
  "docs/chain/eth.md": "---\ntitle: 以太坊\ntags: [区块链]\ndraft: true\n---\n\n智能合约用 Solidity 写。回到 [共识](consensus.md#拜占庭容错)。\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\ntags: [Go]\n---\n\n## GMP 模型\n\ngoroutine 由调度器按 GMP 模型调度。\n",
  "docs/.hidden/x.md": "隐藏的不算\n",
};

async function open(files = FILES) {
  const vault = await makeVault(files);
  const dataDir = await tempDir("data");
  const statuses: IndexStatus[] = [];
  const service = new SearchService({ dataDir, onProgress: (status) => statuses.push(status) });
  await service.open(vault);
  return { vault, dataDir, service, statuses };
}

describe("S-1 全文搜索", () => {
  it("S-1 中文按词搜，结果按文章合并，带小节标题、上下文和高亮位置", async () => {
    const { service } = await open();
    const [hit, ...rest] = await service.search("拜占庭容错");
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ path: "chain/consensus.md", title: "共识算法", private: false, titleHit: false });
    const section = hit?.sections[0];
    expect(section).toMatchObject({ heading: "拜占庭容错", headingNo: 1 });
    expect(section?.snippet).toContain("拜占庭容错");
    const [start, end] = section?.ranges[0] ?? [0, 0];
    expect(section?.snippet.slice(start, end)).toMatch(/拜占庭|容错/);
  });

  it("S-1 多个词是「都包含」；英文不分大小写；最后一个词按前缀找", async () => {
    const { service } = await open();
    expect((await service.search("比特币 智能合约")).length).toBe(0);
    expect((await service.search("GOROUTINE")).map((hit) => hit.path)).toEqual(["go/goroutine.md"]);
    expect((await service.search("gorou")).map((hit) => hit.path)).toEqual(["go/goroutine.md"]);
    expect((await service.search("，。")).length).toBe(0);
  });

  it("S-1 标题命中的排在正文命中的前面；私有文章也搜得到，带私有标记", async () => {
    const { service } = await open();
    const hits = await service.search("以太坊");
    expect(hits.map((hit) => [hit.path, hit.titleHit])).toEqual([
      ["chain/eth.md", true],
      ["chain/consensus.md", false],
    ]);
    expect(hits[0]?.private).toBe(true);
  });

  it("S-1 搜索范围是 docs/ 下的文章和目录页（不含首页、. 开头的目录）", async () => {
    const { service } = await open();
    expect((await service.search("区块链相关")).map((hit) => hit.path)).toEqual(["chain/_index.md"]);
    expect(await service.search("隐藏")).toEqual([]);
    expect(await service.search("首页正文")).toEqual([]);
  });

  it("S-1 随文件变化增量更新：改了、删了、加了", async () => {
    const { service, vault } = await open();
    await writeFiles(vault, { "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\nchannel 用来通信。\n", "docs/new.md": "新加的文章讲 channel\n" });
    await fs.rm(path.join(vault, "docs", "chain", "eth.md"));
    await service.update({ changed: ["go/goroutine.md", "new.md"], removed: ["chain/eth.md"], bulk: false });
    expect(await service.search("goroutine")).toEqual([]);
    expect((await service.search("channel")).map((hit) => hit.path).sort()).toEqual(["go/goroutine.md", "new.md"]);
    expect(await service.search("Solidity")).toEqual([]);
  });

  it("S-1 一次改了很多（bulk）：和磁盘对一遍", async () => {
    const { service, vault } = await open();
    await writeFiles(vault, { "docs/a/b/c.md": "批量加进来的 kubernetes 笔记\n" });
    await service.update({ changed: [], removed: [], bulk: true });
    expect((await service.search("kubernetes")).map((hit) => hit.path)).toEqual(["a/b/c.md"]);
  });

  it("S-1 缓存：第二次打开载入缓存，只重建变了的文件；进度从 0 到建好", async () => {
    const { service, vault, dataDir, statuses } = await open();
    expect(statuses[0]).toMatchObject({ ready: false });
    expect(statuses.at(-1)).toMatchObject({ ready: true, done: 4, total: 4 });
    await service.close();
    await writeFiles(vault, { "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\n改过的正文 select\n" });
    const again: IndexStatus[] = [];
    const second = new SearchService({ dataDir, onProgress: (status) => again.push(status) });
    await second.open(vault);
    expect(again.at(-1)).toMatchObject({ ready: true, total: 1 });
    expect((await second.search("拜占庭")).length).toBe(1);
    expect((await second.search("select")).map((hit) => hit.path)).toEqual(["go/goroutine.md"]);
  });

  it("S-1 缓存：索引没变就不重写缓存；增量更新没改动时不推状态", async () => {
    const { service, vault, dataDir } = await open();
    await service.close();
    const [id] = await fs.readdir(path.join(dataDir, "vaults"));
    const cacheFile = path.join(dataDir, "vaults", String(id), "fulltext.json");
    const written = (await fs.stat(cacheFile)).mtimeMs;
    // 只是修改时间变了：要记进缓存（下次就不用再读这篇），但索引内容没变，界面不用重读
    const touched = path.join(vault, "docs", "chain", "eth.md");
    await fs.utimes(touched, new Date(), new Date(Date.now() + 5000));
    const statuses: IndexStatus[] = [];
    const second = new SearchService({ dataDir, onProgress: (status) => statuses.push(status) });
    await second.open(vault);
    await second.close();
    const afterTouch = (await fs.stat(cacheFile)).mtimeMs;
    expect(afterTouch).not.toBe(written);

    const third = new SearchService({ dataDir, onProgress: (status) => statuses.push(status) });
    await third.open(vault);
    const pushed = statuses.length;
    await third.update({ changed: ["chain/eth.md"], removed: [], bulk: false });
    expect(statuses.length).toBe(pushed);
    await third.close();
    expect((await fs.stat(cacheFile)).mtimeMs).toBe(afterTouch);

    await writeFiles(vault, { "docs/chain/eth.md": "---\ntitle: 以太坊\n---\n\n改了正文 vyper\n" });
    const fourth = new SearchService({ dataDir, onProgress: (status) => statuses.push(status) });
    await fourth.open(vault);
    const before = statuses.length;
    await writeFiles(vault, { "docs/chain/eth.md": "---\ntitle: 以太坊\n---\n\n又改了 huff\n" });
    await fourth.update({ changed: ["chain/eth.md"], removed: [], bulk: false });
    expect(statuses.length).toBe(before + 1);
    expect((await fourth.search("huff")).map((hit) => hit.path)).toEqual(["chain/eth.md"]);
  });
});

describe("S-1 多个词、各种写法（M4 核查）", () => {
  it("S-1 「都包含」按文章算：两个词在同一篇的不同小节里也能搜到", async () => {
    const { service } = await open({
      "docs/db/a.md": "---\ntitle: 笔记\n---\n\n## 数据库基础\n\n关系型数据库的范式。\n\n## 查询优化\n\n建索引能加快查询。\n",
      "docs/db/b.md": "---\ntitle: 别的\n---\n\n只讲数据库。\n",
    });
    const [hit, ...rest] = await service.search("数据库 索引");
    expect(rest).toEqual([]);
    expect(hit?.path).toBe("db/a.md");
    expect(hit?.sections.map((section) => section.heading).sort()).toEqual(["数据库基础", "查询优化"]);
  });

  it("S-1 只有 front matter 的文章、没有正文的目录页，按标题能搜到", async () => {
    const { service } = await open({ "docs/共识算法/_index.md": "---\ntitle: 共识算法\n---\n", "docs/共识算法/cron.md": "---\ntitle: 定时任务 cron\n---\n" });
    expect((await service.search("共识算法")).map((hit) => hit.path)).toEqual(["共识算法/_index.md"]);
    expect((await service.search("cron")).map((hit) => hit.path)).toEqual(["共识算法/cron.md"]);
  });

  it("S-1 用点号连起来的写法里的一段也能搜到；后面的词不按前缀也能对上 vue.js", async () => {
    const { service } = await open({
      "docs/go/fmt.md": "---\ntitle: 打印\n---\n\n用 fmt.Println 和 fmt.Sprintf 输出。\n",
      "docs/web/vue.md": "---\ntitle: 前端\n---\n\n用 vue.js 写界面。\n",
    });
    expect((await service.search("Println")).map((hit) => hit.path)).toEqual(["go/fmt.md"]);
    expect((await service.search("sprintf")).map((hit) => hit.path)).toEqual(["go/fmt.md"]);
    expect((await service.search("vue 界面")).map((hit) => hit.path)).toEqual(["web/vue.md"]);
  });

  it("S-1 用空格、英文隔开的单个汉字：放在哪儿都能搜到，和词的先后无关", async () => {
    const { service } = await open({ "docs/a/lock.md": "---\ntitle: 锁\n---\n\n本文介绍分布式锁。Redis 也能做锁，MySQL 有行锁。\n" });
    for (const query of ["分布式锁", "分布式 锁", "Redis 锁", "锁 Redis", "MySQL 锁"]) {
      expect((await service.search(query)).map((hit) => hit.path), query).toEqual(["a/lock.md"]);
    }
  });

  it("S-1 「B+树」「C++」只找写着它们的文章，不是写着 b 和「树」的都算", async () => {
    const { service } = await open({
      "docs/a/btree.md": "---\ntitle: 索引结构\n---\n\nMySQL 用 B+树 做索引。\n",
      "docs/a/other.md": "---\ntitle: 别的\n---\n\n选项 a、b 都行，画一棵树。\n",
      "docs/a/cpp.md": "---\ntitle: 语言\n---\n\nC++ 的模板。\n",
      "docs/a/c.md": "---\ntitle: C 语言\n---\n\n只讲 c。\n",
    });
    expect((await service.search("B+树")).map((hit) => hit.path)).toEqual(["a/btree.md"]);
    expect((await service.search("C++")).map((hit) => hit.path)).toEqual(["a/cpp.md"]);
  });

  it("S-1 只有一个字母的查询不按前缀展开（不然几乎每篇都命中，太慢）", async () => {
    const { service } = await open({ "docs/a/s.md": "s 型曲线\n", "docs/a/service.md": "service 层\n" });
    expect((await service.search("s")).map((hit) => hit.path)).toEqual(["a/s.md"]);
  });

  it("S-1 建好之前搜索、标签、链接都是空的", async () => {
    const vault = await makeVault(FILES);
    const service = new SearchService({ dataDir: await tempDir("data") });
    const opening = service.open(vault);
    expect(await service.search("拜占庭")).toEqual([]);
    expect(await service.tags()).toEqual([]);
    await opening;
    expect((await service.search("拜占庭")).length).toBe(1);
  });
});

describe("S-1 索引跟着仓库走（M4 核查）", () => {
  it("通用规则 4 指到 docs 外面的目录链接：外面的文件改了也不进索引", async () => {
    const outside = await tempDir("outside");
    await fs.writeFile(path.join(outside, "secret.md"), "绝密内容\n");
    const { service, vault } = await open();
    try {
      await fs.symlink(outside, path.join(vault, "docs", "ext"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return;
    }
    await fs.writeFile(path.join(outside, "secret.md"), "绝密内容，改过了\n");
    await service.update({ changed: ["ext/secret.md"], removed: [], bulk: false });
    expect(await service.search("绝密")).toEqual([]);
  });

  it("S-1 只改了大小写的重命名（A.md → a.md）：不会两篇都留着", async () => {
    const { service, vault } = await open({ "docs/a/Note.md": "---\ntitle: 笔记\n---\n\n独一无二的词\n" });
    await fs.rename(path.join(vault, "docs", "a", "Note.md"), path.join(vault, "docs", "a", "note.md"));
    // Windows 上监听只报新名字
    await service.update({ changed: ["a/note.md"], removed: [], bulk: false });
    expect((await service.search("独一无二")).map((hit) => hit.path)).toEqual(["a/note.md"]);
  });

  it("S-1 换仓库时，还在建的旧仓库停下；之后的结果都是新仓库的", async () => {
    const many = Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`docs/old/${index}.md`, `旧仓库的第 ${index} 篇 alpha\n`]));
    const oldVault = await makeVault(many);
    const newVault = await makeVault({ "docs/new/a.md": "新仓库的文章 beta\n" });
    const statuses: IndexStatus[] = [];
    let switched: Promise<void> | null = null;
    const service = new SearchService({
      dataDir: await tempDir("data"),
      onProgress: (status) => {
        statuses.push(status);
        if (!switched && status.total > 0 && !status.ready) {
          switched = service.open(newVault);
        }
      },
    });
    await service.open(oldVault);
    await switched;
    expect(await service.search("alpha")).toEqual([]);
    expect((await service.search("beta")).map((hit) => hit.path)).toEqual(["new/a.md"]);
    // 旧仓库没有建完：从没推过旧仓库 200 篇都建好的状态
    expect(statuses.some((status) => status.ready && status.total === 200)).toBe(false);
  });

  it("S-1 关掉时还在建：停下来，不用等建完", async () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`docs/x/${index}.md`, `第 ${index} 篇\n`]));
    const vault = await makeVault(many);
    let closing: Promise<void> | null = null;
    const service = new SearchService({
      dataDir: await tempDir("data"),
      onProgress: (status) => {
        if (!closing && status.total > 0 && !status.ready) {
          closing = service.close();
        }
      },
    });
    await service.open(vault);
    await closing;
    expect((await service.status()).ready).toBe(false);
  });

  it("S-1 改了以后不马上写缓存（写的时候索引要卡一阵），关掉时写；一次改了很多但什么都没变时不推状态", async () => {
    const { service, vault, dataDir } = await open();
    await service.close();
    const [id] = await fs.readdir(path.join(dataDir, "vaults"));
    const cacheFile = path.join(dataDir, "vaults", String(id), "fulltext.json");
    const written = (await fs.stat(cacheFile)).mtimeMs;
    const statuses: IndexStatus[] = [];
    const second = new SearchService({ dataDir, onProgress: (status) => statuses.push(status) });
    await second.open(vault);
    const pushed = statuses.length;
    await second.update({ changed: [], removed: [], bulk: true });
    expect(statuses.length).toBe(pushed);
    await writeFiles(vault, { "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\n改成讲 waitgroup\n" });
    await second.update({ changed: ["go/goroutine.md"], removed: [], bulk: false });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await fs.stat(cacheFile)).mtimeMs).toBe(written);
    await second.close();
    expect((await fs.stat(cacheFile)).mtimeMs).not.toBe(written);
  });
});

describe("S-2～S-4 快速打开、标签、链接", () => {
  it("S-2 按标题和路径匹配", async () => {
    const { service } = await open();
    expect((await service.quickOpen("共识")).map((ref) => ref.path)).toEqual(["chain/consensus.md"]);
    expect((await service.quickOpen("go")).map((ref) => ref.path)).toEqual(["go/goroutine.md"]);
    expect((await service.quickOpen("chain 以太")).map((ref) => ref.path)).toEqual(["chain/eth.md"]);
    expect(await service.refs(["go/goroutine.md", "没有.md"])).toEqual([{ path: "go/goroutine.md", title: "Go 并发", private: false }]);
  });

  it("S-2 文件名也算路径的一部分（标题里没有的英文文件名）", async () => {
    const { service } = await open({ "docs/ops/kubernetes-notes.md": "---\ntitle: 容器编排笔记\n---\n\n正文\n" });
    expect((await service.quickOpen("kubernetes")).map((ref) => ref.path)).toEqual(["ops/kubernetes-notes.md"]);
    expect((await service.quickOpen("notes")).map((ref) => ref.path)).toEqual(["ops/kubernetes-notes.md"]);
  });

  it("S-3 标签和各自的文章数，多的在前；点标签列出文章", async () => {
    const { service } = await open();
    expect(await service.tags()).toEqual([
      { tag: "区块链", count: 2 },
      { tag: "Go", count: 1 },
      { tag: "算法", count: 1 },
    ]);
    expect((await service.byTag("区块链")).map((ref) => ref.path)).toEqual(["chain/consensus.md", "chain/eth.md"]);
  });

  it("S-3 同一篇里写了两遍的标签只算一篇", async () => {
    const { service } = await open({ "docs/a/b.md": "---\ntags: [Go, Go]\n---\n\n正文\n" });
    expect(await service.tags()).toEqual([{ tag: "Go", count: 1 }]);
  });

  it("S-4 链到当前文章的、当前文章链出去的", async () => {
    const { service } = await open();
    const links = await service.links("chain/consensus.md");
    expect(links.outgoing.map((ref) => ref.path)).toEqual(["chain/eth.md"]);
    expect(links.incoming.map((ref) => ref.path)).toEqual(["chain/eth.md"]);
    expect((await service.links("go/goroutine.md")).incoming).toEqual([]);
  });

  it("S-4 链接只认指向仓库里 .md 的", () => {
    expect(resolveDocLink("a/b.md", "c.md")).toBe("a/c.md");
    expect(resolveDocLink("a/b.md", "../x/%E4%B8%AD.md#小节")).toBe("x/中.md");
    expect(resolveDocLink("a/b.md", "/docs/y.md")).toBe("y.md");
    expect(resolveDocLink("a/b.md", "https://example.com/a.md")).toBeNull();
    expect(resolveDocLink("a/b.md", "../../outside.md")).toBeNull();
    expect(resolveDocLink("a/b.md", "#anchor")).toBeNull();
    expect(resolveDocLink("a/b.md", "image.png")).toBeNull();
  });
});

describe("A-2 问答的检索、S-7 按 ID 取片段", () => {
  it("A-2 问句里的词不要求都命中：命中的词多的片段在前，带原文、小节、是否私有", async () => {
    const { service } = await open();
    const hits = await service.retrieve("拜占庭容错的共识算法是怎么回事？", 5);
    expect(hits[0]).toMatchObject({
      id: "chain/consensus.md#0",
      path: "chain/consensus.md",
      docTitle: "共识算法",
      heading: "拜占庭容错",
      headingNo: 1,
      private: false,
    });
    expect(hits[0]?.text).toContain("PBFT 是一种拜占庭容错的共识算法");
    // 只命中「共识」的也在（排在后面）
    expect(hits.map((hit) => hit.id)).toContain("chain/eth.md#0");
    expect(hits.find((hit) => hit.id === "chain/eth.md#0")?.private).toBe(true);
    expect(await service.retrieve("？？", 5)).toEqual([]);
    expect(await service.retrieve("完全无关的话题", 5)).toEqual([]);
  });

  it("S-7 按 ID 取片段：不在的跳过", async () => {
    const { service } = await open();
    const chunks = await service.chunks(["go/goroutine.md#0", "chain/没有.md#0", "go/goroutine.md#9"]);
    expect(chunks).toEqual([
      {
        id: "go/goroutine.md#0",
        path: "go/goroutine.md",
        docTitle: "Go 并发",
        heading: "GMP 模型",
        headingNo: 1,
        text: "goroutine 由调度器按 GMP 模型调度。",
        private: false,
      },
    ]);
  });
});

describe("S-1 摘要", () => {
  it("S-1 命中处前后一段，太长时两头加省略号，关键字的位置合并", () => {
    const text = `${"前".repeat(50)}关键字和关键${"后".repeat(200)}`;
    const { snippet, ranges } = makeSnippet(text, ["关键字", "关键"]);
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("…")).toBe(true);
    expect(ranges.map(([start, end]) => snippet.slice(start, end))).toEqual(["关键字", "关键"]);
  });

  it("S-1 英文按整个词高亮（go 不算 algorithm 里的那段）；不分大小写，位置在原文上", () => {
    const { snippet, ranges } = makeSnippet("The algorithm category: Go and GO", ["go"]);
    expect(ranges.map(([start, end]) => snippet.slice(start, end))).toEqual(["Go", "GO"]);
    const turkish = makeSnippet("İstanbul 和 go", ["go"]);
    expect(turkish.ranges.map(([start, end]) => turkish.snippet.slice(start, end))).toEqual(["go"]);
  });

  it("S-1 摘要不会从 emoji 中间切开", () => {
    const text = `${"😀".repeat(40)}关键${"😀".repeat(100)}`;
    const { snippet } = makeSnippet(text, ["关键"]);
    expect(snippet.replace(/^…|…$/g, "")).toMatch(/^(?:😀)+关键(?:😀)+$/u);
  });
});
