import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AiService } from "../../src/ai/service.ts";
import type { AiStreamEvent, AiStreamResult, AiTool } from "../../src/contract/ai.ts";
import { defaultSettings, type Settings } from "../../src/contract/settings.ts";
import { SearchService } from "../../src/index/service.ts";
import { silentLogger } from "../../src/logger.ts";
import { createDoc, readDoc, type VaultContext } from "../../src/vault/docs.ts";
import { buildTree } from "../../src/vault/tree.ts";
import { cleanupTempDirs, fakeAiTool, makeVault, tempDir } from "../helpers.ts";

/**
 * 应用内的 AI（docs/architecture.md 第 7 节）：AI 工具是假的（test/fixtures/fake-ai-cli.mjs，按参数假装是三个工具之一），
 * 它记下每次拉起的参数和提示词（FAKE_AI_LOG），怎么回由 FAKE_AI_SCRIPT 指的文件定。不调真工具。
 */
const services: AiService[] = [];
const saved = { script: process.env.FAKE_AI_SCRIPT, log: process.env.FAKE_AI_LOG };

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  for (const [key, value] of [
    ["FAKE_AI_SCRIPT", saved.script],
    ["FAKE_AI_LOG", saved.log],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await cleanupTempDirs();
});

const FILES: Record<string, string> = {
  "docs/chain/_index.md": "---\ntitle: 区块链\n---\n\n区块链相关的笔记。\n",
  "docs/chain/consensus.md": "---\ntitle: 共识算法\ntags: [区块链]\n---\n\n## 拜占庭容错\n\nPBFT 能容忍三分之一的恶意节点，是一种拜占庭容错的共识算法。\n\n## 工作量证明\n\n比特币用工作量证明达成共识。\n",
  "docs/chain/secret.md": "---\ntitle: 私房笔记\ndraft: true\n---\n\n私下记的共识算法心得。\n",
  "docs/go/_index.md": "---\ntitle: Go\n---\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\ntags: [Go]\n---\n\ngoroutine 由调度器调度。\n",
};

interface Call {
  tool: AiTool;
  web: boolean;
  args: string[];
  prompt: string;
}

type Reply = Record<string, unknown>;

async function setup(options: { tool?: AiTool; toolPath?: string; indexStatus?: { ready: boolean; done: number; total: number } } = {}) {
  const vault = await makeVault(FILES);
  const dataDir = await tempDir("data");
  const dir = await tempDir("fake-ai");
  const scriptFile = path.join(dir, "script.json");
  const logFile = path.join(dir, "calls.jsonl");
  process.env.FAKE_AI_SCRIPT = scriptFile;
  process.env.FAKE_AI_LOG = logFile;
  const settings: Settings = { ...defaultSettings(), vaultPath: vault, ai: { tool: options.tool ?? "claude" } };
  const index = new SearchService({ dataDir, writeCache: false });
  await index.open(vault);
  const events: AiStreamEvent[] = [];
  const context: VaultContext = { vaultRoot: vault, settings, watcher: null, platform: {} };
  const service = new AiService({
    dataDir,
    logger: silentLogger,
    settings: () => settings,
    vaultRoot: () => fs.realpath(vault),
    index: options.indexStatus
      ? {
          retrieve: (query: string, limit?: number) => index.retrieve(query, limit),
          status: async () => ({ ready: false, done: 0, total: 0, ...options.indexStatus }),
        }
      : index,
    indexWaitMs: 300,
    readDoc: (root, docPath) => readDoc(root, docPath),
    tree: (root) => buildTree(path.join(root, "docs"), { logger: silentLogger }),
    createNote: (root, section, name, content) => createDoc({ ...context, vaultRoot: root }, section ?? "收集箱", name, content),
    emit: (event) => events.push(event),
    toolPath: options.toolPath ?? (await fakeAiTool()),
  });
  services.push(service);
  /** 等某个流的结束事件（done 或 error） */
  const finished = async (streamId: string): Promise<AiStreamEvent> => {
    for (let tries = 0; tries < 1000; tries += 1) {
      const end = events.find((event) => event.streamId === streamId && event.type !== "delta");
      if (end) {
        return end;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("流一直没结束");
  };
  /** 假工具接下来怎么回 */
  const reply = (...replies: Reply[]) => fs.writeFile(scriptFile, JSON.stringify({ replies }));
  /** 假工具被拉起了哪几次 */
  const calls = async (): Promise<Call[]> =>
    (await fs.readFile(logFile, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
  return { service, events, finished, reply, calls, settings, vault, dataDir };
}

function askResult(event: AiStreamEvent): Extract<AiStreamResult, { kind: "ask" }> {
  if (event.type !== "done" || event.result.kind !== "ask") {
    throw new Error(`不是问答的结果：${JSON.stringify(event)}`);
  }
  return event.result;
}

const deltas = (events: AiStreamEvent[], streamId: string) =>
  events
    .filter((event) => event.streamId === streamId && event.type === "delta")
    .map((event) => (event.type === "delta" ? event.text : ""))
    .join("");

describe("问答（A-2、A-3，docs/architecture.md 7.2 节）", () => {
  it("A-2 整个知识库：检索到的片段编号放进提示词，问题在最后；流式推文字；完成时这一轮带出处、用量、工具；对话存下来", async () => {
    const { service, events, finished, reply, calls, dataDir } = await setup();
    await reply({ text: "PBFT 能容忍三分之一的恶意节点[1]。比特币用工作量证明[2]。", pieces: 4 });
    const { streamId, conversationId } = await service.ask({ question: "拜占庭容错的共识算法是怎么回事？", scope: "vault", mode: "ask" });
    const turn = askResult(await finished(streamId)).turn;
    expect(deltas(events, streamId)).toBe("PBFT 能容忍三分之一的恶意节点[1]。比特币用工作量证明[2]。");
    const [call] = await calls();
    expect(call?.tool).toBe("claude");
    expect(call?.web).toBe(true);
    expect(call?.prompt).toContain("个人知识库");
    expect(call?.prompt.trimEnd().endsWith("<问题>\n拜占庭容错的共识算法是怎么回事？\n</问题>")).toBe(true);
    expect(turn).toMatchObject({ question: "拜占庭容错的共识算法是怎么回事？", scope: "vault", mode: "ask", stopped: false, tool: "claude", model: "claude-opus-5-5" });
    expect(turn.contextCount).toBeGreaterThan(1);
    expect(turn.answer.map((part) => part.cites)).toEqual([[1], [2], []]);
    // 出处按第一次被引用的顺序编号，对得上提示词里的片段
    expect(turn.sources.map((source) => source.n)).toEqual([1, 2]);
    for (const [index, source] of turn.sources.entries()) {
      expect(call?.prompt).toContain(`[${index + 1}] ${source.title}`);
      expect(call?.prompt).toContain(source.quote);
    }
    expect(turn.webSources).toEqual([]);
    expect(turn.usage).toEqual({ input: 125, output: 30 });
    expect((await service.conversations()).map((item) => item.id)).toEqual([conversationId]);
    const files = await fs.readdir(path.join(dataDir, "vaults"), { recursive: true });
    const file = files.map(String).find((name) => name.endsWith(`${conversationId}.json`)) ?? "";
    expect(JSON.parse(await fs.readFile(path.join(dataDir, "vaults", file), "utf8"))).toMatchObject({ version: 2, id: conversationId, turns: [{ id: turn.id }] });
  });

  it("A-2 AI 自己上网查了：回答里写的网址列为网上的出处", async () => {
    const { service, finished, reply } = await setup();
    await reply({ text: "知识库里没有提到。据最近的报道，见 [示例新闻](https://example.com/news)。" });
    const { streamId } = await service.ask({ question: "最近有什么新项目在用它？", scope: "vault", mode: "ask" });
    expect(askResult(await finished(streamId)).turn.webSources).toEqual([{ url: "https://example.com/news", title: "示例新闻" }]);
  });

  it("A-2 追问：前面的问答（不带引用标记）放进提示词，每一轮按新问题重新检索；不用工具的会话续接", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "第一轮的回答[1]。" });
    const first = await service.ask({ question: "拜占庭容错是什么", scope: "vault", mode: "ask" });
    await finished(first.streamId);
    await reply({ text: "goroutine 由调度器调度[1]。" });
    const second = await service.ask({ conversationId: first.conversationId, question: "goroutine 怎么调度", scope: "vault", mode: "ask" });
    const secondTurn = askResult(await finished(second.streamId)).turn;
    const prompt = (await calls())[1]?.prompt ?? "";
    expect(prompt).toContain("<之前的对话>\n用户：拜占庭容错是什么\n助手：第一轮的回答。\n</之前的对话>");
    expect(prompt).toContain("Go 并发");
    expect(secondTurn.sources[0]).toMatchObject({ n: 1, path: "go/goroutine.md", title: "Go 并发" });
    expect((await calls())[1]?.args).not.toContain("--resume");
    const view = await service.conversation(first.conversationId ?? "");
    expect(view.turns.map((turn) => turn.question)).toEqual(["拜占庭容错是什么", "goroutine 怎么调度"]);
    expect(view.title).toBe("拜占庭容错是什么");
  });

  it("A-2 检索不到片段时照常问，说明一句；私有文章的片段照样交给 AI", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "好" });
    const nothing = await service.ask({ question: "量子力学的薛定谔方程", scope: "vault", mode: "ask" });
    expect(askResult(await finished(nothing.streamId)).turn.contextCount).toBe(0);
    expect((await calls())[0]?.prompt).toContain("（这次没有在知识库里检索到相关片段。）");
    const consensus = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    await finished(consensus.streamId);
    expect((await calls())[1]?.prompt).toContain("私房笔记");
  });

  it("A-2 当前文章：整篇交给 AI，编号 [1]，不检索；编辑器里还没保存的正文也算；私有的照样能问", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "总结在这里[1]。" });
    const first = await service.ask({ question: "总结一下", scope: "doc", mode: "ask", docPath: "chain/consensus.md" });
    const turn = askResult(await finished(first.streamId)).turn;
    const whole = (await calls())[0]?.prompt ?? "";
    expect(whole).toContain("[1] 共识算法\n");
    expect(whole).toContain("## 工作量证明\n\n比特币用工作量证明达成共识。");
    expect(turn).toMatchObject({ scope: "doc", docPath: "chain/consensus.md", contextCount: 1 });
    expect(turn.sources).toMatchObject([{ n: 1, path: "chain/consensus.md", heading: "", headingNo: 0 }]);
    const edited = await service.ask({ question: "看看改过的", scope: "doc", mode: "ask", docPath: "chain/consensus.md", docText: "还没保存的正文：PBFT 换成了 HotStuff。" });
    await finished(edited.streamId);
    expect((await calls())[1]?.prompt).toContain("[1] 共识算法\n还没保存的正文：PBFT 换成了 HotStuff。");
    const secret = await service.ask({ question: "看看", scope: "doc", mode: "ask", docPath: "chain/secret.md" });
    expect(askResult(await finished(secret.streamId)).turn.sources[0]?.private).toBe(true);
    await expect(service.ask({ question: "看看", scope: "doc", mode: "ask" })).rejects.toThrow("没有打开文章");
  });

  it("A-2 全文索引还没建好时提问：等一会，等不到就说明（不当作「没有检索到」、不拉起工具）；先回流 ID，检索期间也能停", async () => {
    const { service, finished, calls } = await setup({ indexStatus: { ready: false, done: 3, total: 10 } });
    const started = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    expect(await finished(started.streamId)).toMatchObject({ type: "error", code: "busy", message: "全文索引还在建立（已处理 3/10），建好了再问" });
    const stopped = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    service.stop(stopped.streamId);
    expect(await finished(stopped.streamId)).toMatchObject({ type: "error", code: "cancelled" });
    expect(await calls()).toEqual([]);
  });

  it("A-2 出错（没登录、额度用完）：报工具说的原因，这一轮不记；对话还能接着问（第一轮出错的新对话也留着）", async () => {
    const { service, finished, reply } = await setup();
    await reply({ error: "Not logged in · Please run /login" });
    const failed = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    expect(await finished(failed.streamId)).toMatchObject({ type: "error", code: "ai_error", message: "Claude Code 出错：Not logged in · Please run /login" });
    expect(await service.conversations()).toEqual([]);
    await reply({ text: "好了" });
    const retry = await service.ask({ conversationId: failed.conversationId, question: "共识算法", scope: "vault", mode: "ask" });
    expect(askResult(await finished(retry.streamId)).conversationId).toBe(failed.conversationId);
    expect((await service.conversation(failed.conversationId ?? "")).turns).toHaveLength(1);
  });

  it("A-2 停止：已经生成的文字保留（记进对话）；一个字还没生成就停止的不记；同一个对话正在答时不能再问", async () => {
    const { service, events, finished, reply } = await setup();
    await reply({ text: "第一句。第二句。第三句。", pieces: 3, delayMs: 300 });
    const running = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    await expect(service.ask({ conversationId: running.conversationId, question: "再问", scope: "vault", mode: "ask" })).rejects.toMatchObject({ code: "busy" });
    for (let tries = 0; tries < 500 && !deltas(events, running.streamId); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    service.stop(running.streamId);
    const turn = askResult(await finished(running.streamId)).turn;
    expect(turn.stopped).toBe(true);
    expect(turn.answer.map((part) => part.text).join("")).toBe(deltas(events, running.streamId));
    expect((await service.conversation(running.conversationId ?? "")).turns).toHaveLength(1);
    await reply({ text: "很慢的回答", silentMs: 3000 });
    const early = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    service.stop(early.streamId);
    expect(await finished(early.streamId)).toMatchObject({ type: "error", code: "cancelled" });
    expect(await service.conversations()).toHaveLength(1);
  });

  it("A-2 Codex 不逐字给：没有 delta，整段到了一起交出；没有模型名", async () => {
    const { service, events, finished, reply } = await setup({ tool: "codex" });
    await reply({ text: "整段的回答[1]。" });
    const { streamId } = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    const turn = askResult(await finished(streamId)).turn;
    expect(deltas(events, streamId)).toBe("");
    expect(turn).toMatchObject({ tool: "codex", usage: { input: 1000, output: 20 } });
    expect(turn).not.toHaveProperty("model");
    expect(turn.sources).toHaveLength(1);
  });

  it("A-1 设置里选的工具没找到：报 command_not_found，说是哪个工具", async () => {
    const { service } = await setup({ tool: "dsh", toolPath: path.join(await tempDir("none"), "没有.cmd") });
    await expect(service.ask({ question: "x", scope: "vault", mode: "ask" })).rejects.toMatchObject({
      code: "command_not_found",
      message: expect.stringContaining("没找到 DeepSeek Harness 的命令 dsh"),
    });
    expect((await service.status()).tools.every((tool) => tool.path === null)).toBe(true);
  });

  it("A-6 存为文章：私有，问题作二级标题，引用标记、出处的相对链接；A-11 删除对话", async () => {
    const { service, finished, reply, vault } = await setup();
    await reply({ text: "PBFT 能容忍三分之一[1]。" });
    const { streamId, conversationId = "" } = await service.ask({ question: "拜占庭容错", scope: "vault", mode: "ask" });
    await finished(streamId);
    const saved = await service.saveAsDoc({ conversationId, title: "关于 PBFT", section: "go" });
    expect(saved.path).toBe("go/关于-PBFT.md");
    const raw = await fs.readFile(path.join(vault, "docs", "go", "关于-PBFT.md"), "utf8");
    expect(raw).toContain("draft: true");
    expect(raw).not.toMatch(/^date:/m);
    expect(raw).toContain("## 拜占庭容错");
    expect(raw).toContain("PBFT 能容忍三分之一[1]。");
    expect(raw).toContain("1. [共识算法 › 拜占庭容错](../chain/consensus.md)");
    await service.deleteConversation(conversationId);
    expect(await service.conversations()).toEqual([]);
    await expect(service.conversation(conversationId)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.conversation("../../etc")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("A-2 流的事件在 ask 返回之后才推：界面先拿到流 ID 再收事件", async () => {
    const { service, events, finished, reply } = await setup();
    await reply({ error: "boom" });
    const started = await service.ask({ question: "共识算法", scope: "vault", mode: "ask" });
    expect(events.filter((event) => event.streamId === started.streamId)).toEqual([]);
    expect(await finished(started.streamId)).toMatchObject({ type: "error", code: "ai_error" });
  });
});

describe("划词菜单（A-4，docs/architecture.md 7.3 节）", () => {
  const quote = { text: "拜占庭容错", before: "前面是一段介绍。", after: "后面接着讲 PBFT。", title: "共识算法" };

  it("A-4 问 AI：选中的文字、文章标题、前后文和问题交给 AI，再加上用「选中的文字加问题」检索到的片段；接着当前对话", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "它是一种容错能力[1]。" });
    const first = await service.ask({ question: "goroutine 怎么调度", scope: "vault", mode: "ask" });
    await finished(first.streamId);
    const started = await service.ask({ conversationId: first.conversationId, question: "这是什么意思", scope: "doc", mode: "ask", quote });
    const turn = askResult(await finished(started.streamId)).turn;
    const prompt = (await calls())[1]?.prompt ?? "";
    expect(prompt).toContain("用户在文章《共识算法》里选中了这段文字：\n<选中的文字>\n拜占庭容错\n</选中的文字>");
    expect(prompt).toContain("<前文>\n前面是一段介绍。\n</前文>");
    expect(prompt).toContain("<问题>\n这是什么意思\n</问题>");
    expect(prompt).toContain("[1] 共识算法 › 拜占庭容错");
    expect(turn).toMatchObject({ question: "这是什么意思", quote: { text: "拜占庭容错", title: "共识算法" }, mode: "ask", scope: "vault" });
    expect((await service.conversation(first.conversationId ?? "")).turns).toHaveLength(2);
  });

  it("A-4 AI 搜索：联网，提示词要它一定上网查；没有问题，用选中的文字检索；网上的出处取回答里的网址", async () => {
    for (const tool of ["claude", "codex", "dsh"] as const) {
      const { service, finished, reply, calls } = await setup({ tool });
      await reply({ text: "知识库里提到了[1]。见 [维基百科](https://example.com/wiki/BFT)。" });
      const started = await service.ask({ question: "", scope: "vault", mode: "search", quote });
      const result = askResult(await finished(started.streamId));
      const [call] = await calls();
      expect(call?.web, tool).toBe(true);
      expect(call?.prompt).toContain("再上网搜索");
      expect(call?.prompt).not.toContain("<问题>");
      expect(result.turn).toMatchObject({ question: "", mode: "search", quote: { text: "拜占庭容错" }, webSources: [{ url: "https://example.com/wiki/BFT", title: "维基百科" }] });
      expect(result.turn.sources[0]).toMatchObject({ path: "chain/consensus.md", heading: "拜占庭容错" });
      expect((await service.conversation(result.conversationId)).title).toBe("AI 搜索：拜占庭容错");
      await expect(service.ask({ question: "", scope: "vault", mode: "search" })).rejects.toMatchObject({ code: "bad_request" });
    }
  });

  it("A-4 翻译：汉字占一半以上译成英文，否则译成中文；流式推过去，完成时带译文、用量、工具", async () => {
    const { service, events, finished, reply, calls } = await setup();
    await reply({ text: "Byzantine fault tolerance" });
    const started = await service.translate("拜占庭容错");
    expect(await finished(started.streamId)).toMatchObject({
      type: "done",
      result: { kind: "translate", text: "Byzantine fault tolerance", usage: { input: 125, output: 30 }, tool: "claude", model: "claude-opus-5-5" },
    });
    expect(deltas(events, started.streamId)).toBe("Byzantine fault tolerance");
    const english = await service.translate("Byzantine fault tolerance");
    await finished(english.streamId);
    const [toEnglish, toChinese] = await calls();
    expect(toEnglish?.prompt).toContain("译成英文");
    expect(toChinese?.prompt).toContain("译成中文");
    expect([toEnglish?.web, toChinese?.web]).toEqual([true, true]);
    // 翻译不进对话记录
    expect(await service.conversations()).toEqual([]);
  });
});

describe("整理建议（A-5，docs/architecture.md 7.3 节）", () => {
  it("A-5 只建议标题、目录；交给 AI 文章和目录列表（私有目录也在）；目录不是已有的就不给；没按格式回答报 ai_error", async () => {
    const { service, reply, calls } = await setup();
    await reply({ text: '好的：{"title": "共识算法入门", "section": "Chain/"}' });
    expect(await service.organize("chain/consensus.md")).toEqual({
      title: { current: "共识算法", suggested: "共识算法入门" },
      section: { current: "chain", suggested: "chain" },
      usage: { input: 125, output: 30 },
      tool: "claude",
    });
    const prompt = (await calls())[0]?.prompt ?? "";
    expect((await calls())[0]?.web).toBe(true);
    expect(prompt).toContain("- go — Go");
    expect(prompt).toContain("- chain — 区块链");
    expect(prompt).not.toContain("标签");
    await reply({ text: '{"title": "x", "section": "没有这个目录"}' });
    expect((await service.organize("chain/consensus.md")).section.suggested).toBeNull();
    await reply({ text: "我觉得挺好的。" });
    await expect(service.organize("chain/consensus.md")).rejects.toMatchObject({ code: "ai_error", message: "AI 没按格式回答，请重试" });
    await expect(service.organize("chain/_index.md")).rejects.toThrow("只有文章");
  });
});

describe("AI 工具（A-1）", () => {
  it("A-1 状态：选的工具、三个工具找没找到和版本", async () => {
    const { service, settings } = await setup({ tool: "codex" });
    const status = await service.status();
    expect(status.tool).toBe("codex");
    expect(status.tools.map((tool) => [tool.tool, tool.version])).toEqual([
      ["claude", "1.0.0"],
      ["codex", "1.0.0"],
      ["dsh", "0.2.2-rc.5"],
    ]);
    settings.ai.tool = "dsh";
    expect((await service.status()).tool).toBe("dsh");
  });

  it("A-1 测试：发一句最短的话，显示能用（工具名、版本、模型）或失败的原因", async () => {
    const { service, reply, calls } = await setup();
    expect(await service.test("claude")).toEqual({ ok: true, message: "能用：Claude Code 1.0.0，模型 claude-opus-5-5" });
    expect((await calls())[0]?.prompt).toContain("只回复 OK");
    // 只有测试不联网（A-1）
    expect((await calls())[0]?.web).toBe(false);
    expect(await service.test("codex")).toEqual({ ok: true, message: "能用：Codex 1.0.0（模型用它自己设置里的默认值）" });
    await reply({ error: "no API key", errorCode: "MISSING_CREDENTIAL" });
    const dsh = await service.test("dsh");
    expect(dsh.ok).toBe(false);
    expect(dsh.message).toMatch(/还没有配 DeepSeek 的 API key.*dsh web/);
    const missing = await setup({ toolPath: path.join(await tempDir("none"), "没有.cmd") });
    expect(await missing.service.test("claude")).toEqual({ ok: false, message: expect.stringContaining("没找到 Claude Code 的命令 claude") });
  });
});
