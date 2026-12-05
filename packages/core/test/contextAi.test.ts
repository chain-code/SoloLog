import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AiService } from "../src/ai/service.ts";
import type { AiStreamEvent } from "../src/contract/ai.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { cleanupTempDirs, fakeAiTool, makeVault, tempDir } from "./helpers.ts";

/**
 * AI 的装配（docs/architecture.md 第 7 节）：经 createCore 走一遍设置、问答的推流、存为文章。
 * AI 工具是假的（test/fixtures/fake-ai-cli.mjs），不调真工具；知识库的 MCP 服务是应用给的，这里给个假的命令（不拉起）。
 */
const saved = process.env.FAKE_AI_SCRIPT;

afterEach(async () => {
  if (saved === undefined) delete process.env.FAKE_AI_SCRIPT;
  else process.env.FAKE_AI_SCRIPT = saved;
  await cleanupTempDirs();
});

const FILES = {
  "docs/go/_index.md": "---\ntitle: Go\n---\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\n---\n\n## 调度\n\ngoroutine 由调度器调度，channel 用来通信。\n",
};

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

/** ai 为假时不注入 AI（和 MCP 一样）；reply 是假工具的回答 */
async function newCore(options: { ai?: boolean; reply?: Record<string, unknown> } = {}) {
  const dataDir = await tempDir("data");
  const script = path.join(await tempDir("fake-ai"), "script.json");
  await fs.writeFile(script, JSON.stringify({ replies: [options.reply ?? { text: "答：调度器负责，见 [Go 并发](go/goroutine.md#调度)。" }] }));
  process.env.FAKE_AI_SCRIPT = script;
  const toolPath = await fakeAiTool();
  const mcpServer = { command: "sololog-app", args: ["sololog-mcp.mjs"], env: {} };
  const core = await createCore({
    dataDir,
    mode: "test",
    logger: silentLogger,
    legacyFile: "none",
    ...(options.ai === false ? {} : { ai: (deps) => new AiService({ ...deps, mcpServer, toolPath }) }),
  });
  return { core, dataDir };
}

describe("AI 的装配（A-1～A-11）", () => {
  it("A-1 设置里选工具，以前的 model 项读到就丢掉；不注入 AI（MCP）时状态说三个工具都没有，调用报 not_configured", async () => {
    const dataDir = await tempDir("data");
    await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({ ai: { model: "claude-opus-5-5" } }));
    const bare = await createCore({ dataDir, mode: "test", logger: silentLogger, legacyFile: "none" });
    try {
      expect(bare.settings.current().ai).toEqual({ tool: "claude" });
      expect(await bare.ai.status()).toEqual({
        tool: "claude",
        tools: ["claude", "codex", "dsh"].map((tool) => ({ tool, path: null, version: null, outsidePath: false })),
      });
      await expect(bare.ai.ask({ question: "在吗", mode: "ask" })).rejects.toMatchObject({ code: "not_configured" });
      expect((await bare.ai.test("claude")).ok).toBe(false);
      await bare.settings.save({ ai: { tool: "codex" } });
      expect(bare.settings.current().ai).toEqual({ tool: "codex" });
      expect(JSON.parse(await fs.readFile(path.join(dataDir, "settings.json"), "utf8")).ai).toEqual({ tool: "codex" });
    } finally {
      await bare.close();
    }
    const { core } = await newCore();
    try {
      expect((await core.ai.status(true)).tools.map((tool) => tool.version)).toEqual(["1.0.0", "1.0.0", "0.2.2-rc.5"]);
      expect(await core.ai.test("codex")).toMatchObject({ ok: true });
    } finally {
      await core.close();
    }
  });

  it("A-2 问答的流经 ai.event 推出去；A-6 存为文章（私有，默认进收集箱，文章链接按收集箱改写）；A-11 对话按内容仓库分开", async () => {
    const vault = await makeVault(FILES);
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n" });
    const { core } = await newCore();
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });

      const started = await core.ai.ask({ question: "goroutine 怎么调度", mode: "ask", doc: { path: "go/goroutine.md", title: "Go 并发" } });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && (event.type === "done" || event.type === "error")), Boolean);
      expect(end).toMatchObject({ type: "done", result: { kind: "ask" } });
      expect(events.filter((event) => event.type === "delta" && event.streamId === started.streamId).length).toBeGreaterThan(1);
      if (end?.type !== "done" || end.result.kind !== "ask") {
        throw new Error("没有完成");
      }
      const { conversationId, turn } = end.result;
      expect(turn.answer).toEqual([{ text: "答：调度器负责，见 [Go 并发](go/goroutine.md#调度)。", cites: [] }]);

      // 一条回答存为文章：默认进收集箱（不在就建好），私有
      const saved = await core.ai.saveAsDoc({ conversationId, turnId: turn.id, title: "调度笔记" });
      expect(saved.path).toBe("收集箱/调度笔记.md");
      const raw = await fs.readFile(path.join(vault, "docs", saved.path), "utf8");
      expect(raw).toContain("draft: true");
      // X-2：只写模板里的和 title、draft，不写 date
      expect(raw).not.toMatch(/^date:/m);
      expect(raw).toContain("## goroutine 怎么调度");
      expect(raw).toContain("[Go 并发](../go/goroutine.md#调度)");
      // A-12 复制回答：这一轮回答的 Markdown，链接还是相对 docs/；没有这一轮时报 not_found
      expect(await core.ai.answerMarkdown({ conversationId, turnId: turn.id })).toBe("答：调度器负责，见 [Go 并发](go/goroutine.md#调度)。");
      await expect(core.ai.answerMarkdown({ conversationId, turnId: "没有这一轮" })).rejects.toMatchObject({ code: "not_found" });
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

  it("A-11 回答的时候换了内容仓库：这一轮照样存进提问时的仓库，新仓库里没有", async () => {
    const vault = await makeVault(FILES);
    const other = await makeVault({ "docs/x/_index.md": "---\ntitle: X\n---\n" });
    // 回答慢慢地流：流到一半时换仓库
    const { core } = await newCore({ reply: { text: "慢慢地说完。", pieces: 6, delayMs: 100 } });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });
      const started = await core.ai.ask({ question: "goroutine 怎么调度", mode: "ask" });
      await until(() => events.some((event) => event.streamId === started.streamId && event.type === "delta"), Boolean);
      await core.settings.save({ vaultPath: other });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && (event.type === "done" || event.type === "error")), Boolean);
      expect(end).toMatchObject({ type: "done" });
      expect(await core.ai.conversations()).toEqual([]);
      await core.settings.save({ vaultPath: vault });
      expect((await core.ai.conversations()).map((item) => item.id)).toEqual([started.conversationId]);
    } finally {
      await core.close();
    }
  });

  it("A-2 退出时停掉进行中的工具，已经生成的部分存好", async () => {
    const vault = await makeVault(FILES);
    const { core } = await newCore({ reply: { text: "第一句。第二句。第三句。", pieces: 3, delayMs: 500 } });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    await core.settings.save({ vaultPath: vault });
    const started = await core.ai.ask({ question: "goroutine 怎么调度", mode: "ask" });
    await until(() => events.some((event) => event.streamId === started.streamId && event.type === "delta"), Boolean);
    await core.close();
    const end = events.find((event) => event.streamId === started.streamId && (event.type === "done" || event.type === "error"));
    expect(end?.type === "done" && end.result.kind === "ask" && end.result.turn.stopped).toBe(true);
  });

  it("A-6 存为文章：回答里文章链接的空格编码，不用尖括号（存的时候 < 会写成 &lt;）", async () => {
    const vault = await makeVault({ "docs/lang/_index.md": "---\ntitle: 语言\n---\n", "docs/lang/C 语言 笔记.md": "---\ntitle: C 语言笔记\n---\n\n指针是 C 的特色。\n" });
    const { core } = await newCore({ reply: { text: "见 [C 语言笔记](<lang/C 语言 笔记.md>)。" } });
    const events: AiStreamEvent[] = [];
    core.events.on("ai.event", (event) => events.push(event));
    try {
      await core.settings.save({ vaultPath: vault });
      const started = await core.ai.ask({ question: "指针", mode: "ask" });
      const end = await until(() => events.find((event) => event.streamId === started.streamId && (event.type === "done" || event.type === "error")), Boolean);
      if (end?.type !== "done" || end.result.kind !== "ask") {
        throw new Error(`没有完成：${JSON.stringify(end)}`);
      }
      const saved = await core.ai.saveAsDoc({ conversationId: end.result.conversationId, title: "指针" });
      const raw = await fs.readFile(path.join(vault, "docs", saved.path), "utf8");
      expect(raw).toContain("[C 语言笔记](../lang/C%20语言%20笔记.md)");
    } finally {
      await core.close();
    }
  });
});
