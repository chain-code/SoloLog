import { readdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AiService } from "../src/ai/service.ts";
import type { AiStreamEvent } from "../src/contract/ai.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import type { SecretCipher } from "../src/settings/secrets.ts";
import { claudeEvents, type FakeRequest, fakeFetch, jsonResponse, sseResponse, voyageResponse } from "./fixtures/fake-ai.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

/**
 * AI 的装配（docs/architecture.md 第 7 节）：经 createCore 走一遍密钥、问答的推流、存为文章、生成向量的任务、
 * 文章保存后在后台补向量、语义搜索。AI 的两个服务都用假的 fetch，不调真接口。
 */
afterEach(cleanupTempDirs);

const fakeCipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => new TextEncoder().encode(`enc:${plain}`),
  decrypt: (bytes) => new TextDecoder().decode(bytes).slice(4),
};

const FILES = {
  "docs/go/_index.md": "---\ntitle: Go\n---\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\n## 调度\n\ngoroutine 由调度器调度，channel 用来通信。\n",
};

/** Models 接口说模型在；向量按文字算；问答引用第一个 document 的开头（没有 document 时说没有相关内容） */
function handler(request: FakeRequest): Response {
  if (request.url.includes("/v1/models/")) {
    return jsonResponse(200, { id: "claude-opus-5-5", type: "model", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z" });
  }
  if (request.url.endsWith("/embeddings")) {
    return voyageResponse((request.body as { input: string[] }).input);
  }
  const messages = (request.body as { messages: Array<{ content: unknown }> }).messages;
  const content = messages.at(-1)?.content;
  const blocks = Array.isArray(content) ? (content as Array<{ type: string; source?: { data?: string } }>) : [];
  const quote = blocks.find((block) => block.type === "document")?.source?.data?.slice(0, 6) ?? "";
  return sseResponse(
    claudeEvents({
      texts: quote ? ["答：", { text: "调度器负责。", citations: [{ document_index: 0, cited_text: quote }] }] : ["没有相关内容。"],
      pieces: 2,
    }),
  );
}

async function until<T>(read: () => T | Promise<T>, done: (value: T) => boolean, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

/** ai 为假时不注入 AI（和 MCP 一样）；cipher 为假时没有系统加密；reply 换掉假服务的回答 */
async function newCore(options: { ai?: boolean; cipher?: boolean; index?: boolean; watch?: boolean; reply?: (request: FakeRequest) => Response } = {}) {
  const dataDir = await tempDir("data");
  const fake = fakeFetch(options.reply ?? handler);
  const core = await createCore({
    dataDir,
    mode: "test",
    logger: silentLogger,
    legacyFile: "none",
    ...(options.index ? { index: true } : {}),
    ...(options.watch ? { watch: true } : {}),
    ...(options.cipher === false ? {} : { cipher: fakeCipher }),
    ...(options.ai === false ? {} : { ai: (deps) => new AiService({ ...deps, fetch: fake.fetch, embedDelayMs: 50 }) }),
  });
  return { core, dataDir, fake };
}

type TestCore = Awaited<ReturnType<typeof newCore>>["core"];

async function jobDone(core: TestCore, id: string) {
  return until(() => core.jobs.get(id), (job) => job.status !== "running");
}

/** 向量文件里记着的文章路径（直接读文件：看的是写进了哪个仓库的目录） */
async function vectorPaths(dataDir: string): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  const vaults = path.join(dataDir, "vaults");
  for (const id of await readdir(vaults).catch(() => [] as string[])) {
    const index = await readFile(path.join(vaults, id, "vectors", "chunks.json"), "utf8").catch(() => null);
    if (index) {
      result.set(id, [...new Set((JSON.parse(index) as { entries: Array<{ path: string }> }).entries.map((entry) => entry.path))].sort());
    }
  }
  return result;
}

describe("AI 的装配（A-1～A-11、S-7）", () => {
  it("A-1、X-5 没有系统加密时存不了密钥；有加密时只知道填没填；设置里的 AI 项去掉空白和接口地址末尾的斜杠", async () => {
    const plain = await newCore({ cipher: false });
    try {
      const status = await plain.core.ai.status();
      expect(status.keys).toEqual({ anthropic: false, voyage: false });
      expect(status.secretsUnavailable).toBe("这里不能读写密钥");
      await expect(plain.core.secrets.set("anthropic", "sk-test")).rejects.toMatchObject({ code: "not_configured" });
    } finally {
      await plain.core.close();
    }
    // 不注入 AI（MCP）：状态说不能用，调用报 not_configured
    const bare = await newCore({ ai: false });
    try {
      expect(await bare.core.ai.status()).toMatchObject({ secretsUnavailable: "这里不能用 AI（只有应用里能用）", semanticReady: false });
      await expect(bare.core.ai.ask({ question: "在吗", scope: "vault" })).rejects.toMatchObject({ code: "not_configured" });
      await expect(bare.core.search.semantic("调度")).rejects.toMatchObject({ code: "not_configured" });
    } finally {
      await bare.core.close();
    }

    const { core, dataDir, fake } = await newCore();
    try {
      await core.secrets.set("anthropic", "  sk-test  ");
      expect((await core.ai.status()).keys).toEqual({ anthropic: true, voyage: false });
      expect(await core.secrets.test("anthropic")).toEqual({ ok: true, message: "密钥可以用，模型 claude-opus-5-5 可以调用" });
      expect(fake.requests.at(-1)?.url).toContain("/v1/models/claude-opus-5-5");
      // 存的是加密后的，文件里没有原文
      expect(await readFile(path.join(dataDir, "secrets.json"), "utf8")).not.toContain("sk-test");
      await core.secrets.clear("anthropic");
      expect((await core.ai.status()).keys.anthropic).toBe(false);

      await core.settings.save({
        ai: { model: " claude-opus-5-5 ", embedModel: " voyage-4-large", embedBaseUrl: " https://ai.example.com/v1// ", excludePrivate: true },
      });
      expect(core.settings.current().ai).toEqual({
        model: "claude-opus-5-5",
        embedModel: "voyage-4-large",
        embedBaseUrl: "https://ai.example.com/v1",
        excludePrivate: true,
      });
    } finally {
      await core.close();
    }
  });

  it("A-2 问答的流经 ai.event 推出去；A-6 存为文章（私有，默认进收集箱）；A-11 对话按内容仓库分开", async () => {
    const vault = await makeVault(FILES);
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n" });
    const { core } = await newCore({ index: true });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      await core.secrets.set("anthropic", "sk-test");

      const started = await core.ai.ask({ question: "goroutine 怎么调度", scope: "vault" });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && event.type !== "delta"), Boolean);
      expect(end).toMatchObject({ type: "done", result: { kind: "ask" } });
      expect(events.filter((event) => event.type === "delta" && event.streamId === started.streamId).length).toBeGreaterThan(1);
      if (end?.type !== "done" || end.result.kind !== "ask") {
        throw new Error("没有完成");
      }
      const { conversationId, turn } = end.result;
      expect(turn.contextCount).toBeGreaterThan(0);
      expect(turn.sources.map((source) => source.path)).toEqual(["go/goroutine.md"]);
      expect(turn.answer.map((part) => part.text).join("")).toBe("答：调度器负责。");

      // 一条回答存为文章：默认进收集箱（不在就建好），私有
      const saved = await core.ai.saveAsDoc({ conversationId, turnId: turn.id, title: "调度笔记" });
      expect(saved.path).toBe("收集箱/调度笔记.md");
      const raw = await readFile(path.join(vault, "docs", saved.path), "utf8");
      expect(raw).toContain("draft: true");
      expect(raw).toContain("## goroutine 怎么调度");
      expect(JSON.stringify(await core.vault.tree(true))).toContain("收集箱/调度笔记.md");
      // 整段对话存进指定的目录；目录不能跑到 docs 外面
      expect((await core.ai.saveAsDoc({ conversationId, title: "放在 Go 里", section: "go" })).path).toBe("go/放在-Go-里.md");
      await expect(core.ai.saveAsDoc({ conversationId, title: "外面", section: "../外面" })).rejects.toMatchObject({ code: "bad_request" });

      expect((await core.ai.conversations()).map((item) => item.id)).toEqual([conversationId]);
      // 换一个内容仓库：看不到上一个仓库的对话；换回来还在
      await core.settings.save({ vaultPath: other });
      expect(await core.ai.conversations()).toEqual([]);
      await core.settings.save({ vaultPath: vault });
      expect((await core.ai.conversation(conversationId)).turns).toHaveLength(1);
      await core.ai.deleteConversation(conversationId);
      expect(await core.ai.conversations()).toEqual([]);
    } finally {
      await core.close();
    }
  });

  it("A-8 生成向量的任务只做新的、改过的；文章保存后在后台补上；S-7 语义搜索标出命中方式", async () => {
    const vault = await makeVault(FILES);
    const { core, fake } = await newCore({ index: true, watch: true });
    const embeddings = () => fake.requests.filter((request) => request.url.endsWith("/embeddings")).length;
    const finished = (id: string) => until(() => core.jobs.get(id), (job) => job.status !== "running");
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      // 没填向量服务的密钥：语义搜索不能用
      await expect(core.search.semantic("调度器")).rejects.toMatchObject({ code: "not_configured" });
      await core.secrets.set("voyage", "pa-test");

      const first = await finished(core.jobs.start("embed").id);
      expect(first.status).toBe("success");
      expect(first.paths.map((item) => item.label)).toEqual(["内容仓库", "向量服务"]);
      const total = first.result.embed?.total ?? 0;
      expect(first.result.embed).toEqual({ done: total, total });
      expect(total).toBeGreaterThan(0);
      const status = await core.ai.status();
      expect(status).toMatchObject({ semanticReady: true, vectorModelChanged: false, vectors: { model: "voyage-4-large", count: total } });

      // 再跑一次：没有新的、改过的，不再请求向量服务
      const before = embeddings();
      const second = await finished(core.jobs.start("embed").id);
      expect(second.status).toBe("success");
      expect(second.result.embed).toEqual({ done: 0, total: 0 });
      expect(embeddings()).toBe(before);

      const hits = await core.search.semantic("调度器", 10);
      expect(hits[0]?.path).toBe("go/goroutine.md");
      expect(["literal", "semantic", "both"]).toContain(hits[0]?.match);

      // 保存文章、加了一个小节：过一会儿后台补上它的向量
      const doc = await core.vault.readDoc("go/goroutine.md");
      await core.vault.saveDoc("go/goroutine.md", `${doc.body}\n## 新的小节\n\n新加的一段。\n`, doc.version);
      const after = await until(async () => (await core.ai.status()).vectors?.count ?? 0, (count) => count > total);
      expect(after).toBe(total + 1);

      // 换了向量模型：语义搜索要等重新生成
      await core.settings.save({ ai: { ...core.settings.current().ai, embedModel: "voyage-4-lite" } });
      expect(await core.ai.status()).toMatchObject({ semanticReady: false, vectorModelChanged: true });
    } finally {
      await core.close();
    }
  });

  it("A-11 回答的时候换了内容仓库：这一轮照样存进提问时的仓库，新仓库里没有", async () => {
    const vault = await makeVault(FILES);
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n" });
    // 回答慢慢地流：流到一半时换仓库
    const slow = (request: FakeRequest) =>
      request.url.includes("/v1/messages") ? sseResponse(claudeEvents({ texts: ["慢慢地说完。"], pieces: 6 }), 60) : handler(request);
    const { core } = await newCore({ index: true, reply: slow });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      await core.secrets.set("anthropic", "sk-test");
      const started = await core.ai.ask({ question: "goroutine 怎么调度", scope: "vault" });
      await until(() => events.some((event) => event.streamId === started.streamId && event.type === "delta"), Boolean);
      await core.settings.save({ vaultPath: other });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && event.type !== "delta"), Boolean);
      expect(end).toMatchObject({ type: "done" });
      expect(await core.ai.conversations()).toEqual([]);
      await core.settings.save({ vaultPath: vault });
      expect((await core.ai.conversations()).map((item) => item.id)).toEqual([started.conversationId]);
    } finally {
      await core.close();
    }
  });

  it("A-8 生成向量的时候换了内容仓库：照样读原来的仓库、写原来的向量，不误删；新仓库的不动", async () => {
    const vault = await makeVault(FILES);
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n", "docs/x/y.md": "---\ntitle: Y\n---\n\n另一个仓库的内容。\n" });
    const { core, dataDir } = await newCore({ index: true });
    try {
      await core.settings.save({ vaultPath: vault });
      await core.secrets.set("voyage", "pa-test");
      expect((await jobDone(core, core.jobs.start("embed").id)).status).toBe("success");
      const before = await vectorPaths(dataDir);
      // 再生成一次，刚开始就换仓库
      const second = core.jobs.start("embed");
      await core.settings.save({ vaultPath: other });
      const job = await jobDone(core, second.id);
      expect(job.status).toBe("success");
      // 任务面板上显示的是开始时的仓库，做的也是它
      expect(job.paths[0]?.path).toBe(await realpath(vault));
      expect(await vectorPaths(dataDir)).toEqual(before);
      expect([...before.values()]).toEqual([["go/_index.md", "go/goroutine.md"]]);
    } finally {
      await core.close();
    }
  });

  it("A-8 目录改名以后在后台补：向量挂到新路径上，内容没变的沿用已有的向量，不再请求向量服务", async () => {
    const vault = await makeVault(FILES);
    const { core, fake, dataDir } = await newCore({ index: true, watch: true });
    const embeddings = () => fake.requests.filter((request) => request.url.endsWith("/embeddings")).length;
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      await core.secrets.set("voyage", "pa-test");
      expect((await jobDone(core, core.jobs.start("embed").id)).status).toBe("success");
      const requests = embeddings();
      await core.vault.renameSection("go", "golang");
      const moved = await until(
        async () => [...(await vectorPaths(dataDir)).values()].flat(),
        (paths) => paths.includes("golang/goroutine.md"),
      );
      expect(moved).toEqual(["golang/_index.md", "golang/goroutine.md"]);
      expect(embeddings()).toBe(requests);
      expect((await core.search.semantic("调度器", 5))[0]?.path).toBe("golang/goroutine.md");
    } finally {
      await core.close();
    }
  });

  it("A-8 在外面改了目录名、同时改了其中一节（像合并那样）：没变的沿用，改过的那一节和标题跟着变的目录页在后台补上", async () => {
    const vault = await makeVault({
      // 目录页没写 title：标题跟着文件夹名
      "docs/go/_index.md": "---\nweight: 1\n---\n",
      "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\n## 调度\n\ngoroutine 由调度器调度。\n\n## 通信\n\nchannel 用来通信。\n",
    });
    const { core, fake, dataDir } = await newCore({ index: true, watch: true });
    const embedInputs = () =>
      fake.requests.filter((request) => request.url.endsWith("/embeddings")).map((request) => (request.body as { input: string[] }).input);
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      await core.secrets.set("voyage", "pa-test");
      expect((await jobDone(core, core.jobs.start("embed").id)).status).toBe("success");
      const before = embedInputs().length;
      await rename(path.join(vault, "docs", "go"), path.join(vault, "docs", "golang"));
      await writeFile(
        path.join(vault, "docs", "golang", "goroutine.md"),
        "---\ntitle: Go 并发\n---\n\n## 调度\n\ngoroutine 由调度器调度。\n\n## 通信\n\n改过的通信。\n",
      );
      const paths = await until(
        async () => [...(await vectorPaths(dataDir)).values()].flat(),
        (list) => list.includes("golang/goroutine.md") && list.includes("golang/_index.md"),
      );
      expect(paths).toEqual(["golang/_index.md", "golang/goroutine.md"]);
      const added = embedInputs().slice(before).flat();
      expect(added).toHaveLength(2);
      expect(added.some((text) => text.includes("改过的通信。"))).toBe(true);
      expect(added.some((text) => text.includes("goroutine 由调度器调度"))).toBe(false);
    } finally {
      await core.close();
    }
  });

  it("A-9 打开「AI 不读取私有文章」后，在后台删掉已有的私有文章的向量", async () => {
    const vault = await makeVault({ ...FILES, "docs/go/secret.md": "---\ntitle: 私房笔记\ndraft: true\n---\n\n私下记的调度心得。\n" });
    const { core, dataDir } = await newCore({ index: true, watch: true });
    try {
      await core.settings.save({ vaultPath: vault });
      await core.secrets.set("voyage", "pa-test");
      expect((await jobDone(core, core.jobs.start("embed").id)).status).toBe("success");
      expect([...(await vectorPaths(dataDir)).values()].flat()).toContain("go/secret.md");
      await core.settings.save({ ai: { ...core.settings.current().ai, excludePrivate: true } });
      const paths = await until(
        async () => [...(await vectorPaths(dataDir)).values()].flat(),
        (list) => !list.includes("go/secret.md"),
      );
      expect(paths).toEqual(["go/_index.md", "go/goroutine.md"]);
    } finally {
      await core.close();
    }
  });

  it("A-6 存为文章：出处的链接里 # % ? 编码（「C# 笔记」不会被当成锚点）", async () => {
    const vault = await makeVault({ "docs/lang/_index.md": "---\ntitle: 语言\n---\n", "docs/lang/C# 笔记.md": "---\ntitle: C# 笔记\n---\n\n委托和事件是 C# 的特色。\n" });
    const { core } = await newCore({ index: true });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });
      await until(() => core.search.status(), (status) => status.ready);
      await core.secrets.set("anthropic", "sk-test");
      const started = await core.ai.ask({ question: "委托和事件", scope: "vault" });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && event.type !== "delta"), Boolean);
      if (end?.type !== "done" || end.result.kind !== "ask") {
        throw new Error(`没有完成：${JSON.stringify(end)}`);
      }
      expect(end.result.turn.sources[0]?.path).toBe("lang/C# 笔记.md");
      const saved = await core.ai.saveAsDoc({ conversationId: end.result.conversationId, title: "委托", section: "lang" });
      const raw = await readFile(path.join(vault, "docs", saved.path), "utf8");
      expect(raw).toContain("(<C%23 笔记.md>)");
    } finally {
      await core.close();
    }
  });
});
