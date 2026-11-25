import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AiStreamEvent, AiStreamResult } from "../../src/contract/ai.ts";
import { defaultSettings, type Settings } from "../../src/contract/settings.ts";
import { AiService } from "../../src/ai/service.ts";
import { SearchService } from "../../src/index/service.ts";
import { VectorStore } from "../../src/index/vectors.ts";
import { silentLogger } from "../../src/logger.ts";
import { type SecretCipher, SecretStore } from "../../src/settings/secrets.ts";
import { vaultId } from "../../src/settings/state.ts";
import { createDoc, readDoc, type VaultContext } from "../../src/vault/docs.ts";
import { buildTree } from "../../src/vault/tree.ts";
import {
  claudeEvents,
  claudeJson,
  type FakeRequest,
  fakeFetch,
  fakeVector,
  jsonResponse,
  type ScriptedAnswer,
  sseResponse,
  voyageResponse,
} from "../fixtures/fake-ai.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";
import { runJob } from "../jobRun.ts";

/** 每个测试建的服务：先关掉（等后台补向量写完），再删临时目录 */
const services: AiService[] = [];

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
  await cleanupTempDirs();
});

const FILES: Record<string, string> = {
  "docs/chain/_index.md": "---\ntitle: 区块链\n---\n\n区块链相关的笔记。\n",
  "docs/chain/consensus.md": "---\ntitle: 共识算法\ntags: [区块链]\n---\n\n## 拜占庭容错\n\nPBFT 能容忍三分之一的恶意节点，是一种拜占庭容错的共识算法。\n\n## 工作量证明\n\n比特币用工作量证明达成共识。\n",
  "docs/chain/secret.md": "---\ntitle: 私房笔记\ndraft: true\n---\n\n私下记的共识算法心得。\n",
  "docs/go/_index.md": "---\ntitle: Go\n---\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\ntags: [Go]\n---\n\ngoroutine 由调度器调度。\n",
};

const fakeCipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => new TextEncoder().encode(`enc:${plain}`),
  decrypt: (bytes) => new TextDecoder().decode(bytes).slice(4),
};

type Handler = (request: FakeRequest) => Response | Promise<Response>;

async function setup(
  options: {
    files?: Record<string, string>;
    ai?: Partial<Settings["ai"]>;
    voyage?: boolean;
    handler?: Handler;
    /** 换掉索引的状态（测索引还没建好时提问） */
    indexStatus?: { ready: boolean; done: number; total: number };
  } = {},
) {
  const vault = await makeVault(options.files ?? FILES);
  const dataDir = await tempDir("data");
  const settings: Settings = { ...defaultSettings(), vaultPath: vault, ai: { ...defaultSettings().ai, ...options.ai } };
  const index = new SearchService({ dataDir, writeCache: false });
  await index.open(vault);
  const secrets = new SecretStore(dataDir, fakeCipher);
  await secrets.set("anthropic", "sk-test");
  if (options.voyage) {
    await secrets.set("voyage", "pa-test");
  }
  const events: AiStreamEvent[] = [];
  let handler: Handler = options.handler ?? (() => sseResponse(claudeEvents({ texts: ["没有设置回答"] })));
  const fake = fakeFetch((request) => handler(request));
  const context: VaultContext = { vaultRoot: vault, settings, watcher: null, platform: {} };
  const service = new AiService({
    dataDir,
    logger: silentLogger,
    settings: () => settings,
    secrets,
    vaultRoot: () => fs.realpath(vault),
    index: options.indexStatus
      ? {
          retrieve: (query: string, limit?: number) => index.retrieve(query, limit),
          chunks: (ids: string[]) => index.chunks(ids),
          search: (query: string, limit?: number) => index.search(query, limit),
          tags: (tagOptions?: { excludePrivate?: boolean }) => index.tags(tagOptions),
          status: async () => ({ ready: false, done: 0, total: 0, ...options.indexStatus }),
        }
      : index,
    indexWaitMs: 300,
    readDoc: (root, docPath) => readDoc(root, docPath),
    tree: (root) => buildTree(path.join(root, "docs"), { logger: silentLogger }),
    createNote: (root, section, name, content) => createDoc({ ...context, vaultRoot: root }, section ?? "收集箱", name, content),
    emit: (event) => events.push(event),
    fetch: fake.fetch,
    embedDelayMs: 50,
  });
  services.push(service);
  /** 等某个流的结束事件（done 或 error） */
  const finished = async (streamId: string): Promise<AiStreamEvent> => {
    for (let tries = 0; tries < 400; tries += 1) {
      const end = events.find((event) => event.streamId === streamId && event.type !== "delta");
      if (end) {
        return end;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("流一直没结束");
  };
  const setHandler = (next: Handler) => {
    handler = next;
  };
  return { service, events, fake, finished, setHandler, settings, vault, dataDir, index };
}

function askResult(event: AiStreamEvent): Extract<AiStreamResult, { kind: "ask" }> {
  if (event.type !== "done" || event.result.kind !== "ask") {
    throw new Error(`不是问答的结果：${JSON.stringify(event)}`);
  }
  return event.result;
}

/** 请求里的 document 块的标题 */
function documentTitles(request: FakeRequest | undefined): string[] {
  const body = request?.body as { messages: Array<{ content: Array<{ type: string; title?: string }> | string }> } | undefined;
  const last = body?.messages.at(-1)?.content;
  return Array.isArray(last) ? last.filter((block) => block.type === "document").map((block) => block.title ?? "") : [];
}

describe("问答（A-2、A-3，docs/architecture.md 7.2 节）", () => {
  it("A-2 整个知识库：检索到的片段作为开了引用的 document，问题在最后；流式推文字；完成时这一轮带出处、用量；对话存下来", async () => {
    const answer: ScriptedAnswer = {
      thinking: true,
      texts: ["PBFT ", { text: "能容忍三分之一的恶意节点。", citations: [{ document_index: 0, cited_text: "PBFT 能容忍三分之一的恶意节点" }] }],
    };
    const { service, events, fake, finished, dataDir } = await setup({ handler: () => sseResponse(claudeEvents(answer)) });
    const { streamId, conversationId } = await service.ask({ question: "拜占庭容错的共识算法是怎么回事？", scope: "vault" });
    const turn = askResult(await finished(streamId)).turn;
    expect(events.filter((event) => event.type === "delta").map((event) => (event.type === "delta" ? event.text : "")).join("")).toBe(
      "PBFT 能容忍三分之一的恶意节点。",
    );
    const body = fake.requests[0]?.body as Record<string, unknown> & { messages: Array<{ role: string; content: Array<Record<string, unknown>> }> };
    expect(body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 64_000,
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
    });
    expect(body).not.toHaveProperty("thinking");
    expect(fake.requests[0]?.headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");
    expect(String(body.system)).toContain("个人知识库");
    const content = body.messages[0]?.content ?? [];
    expect(content[0]).toMatchObject({ type: "document", title: "共识算法 › 拜占庭容错", citations: { enabled: true }, source: { type: "text", media_type: "text/plain" } });
    expect(content.at(-1)).toEqual({ type: "text", text: "拜占庭容错的共识算法是怎么回事？" });
    expect(turn).toMatchObject({ question: "拜占庭容错的共识算法是怎么回事？", scope: "vault", stopped: false, model: "claude-opus-5-5" });
    expect(turn.contextCount).toBeGreaterThan(0);
    expect(turn.answer).toEqual([
      { text: "PBFT ", cites: [] },
      { text: "能容忍三分之一的恶意节点。", cites: [1] },
    ]);
    expect(turn.sources).toEqual([
      { n: 1, path: "chain/consensus.md", title: "共识算法", heading: "拜占庭容错", headingNo: 1, private: false, quotes: ["PBFT 能容忍三分之一的恶意节点"] },
    ]);
    expect(turn.usage).toEqual({ input: 1200, cacheRead: 800, cacheWrite: 0, output: 300 });
    expect((await service.conversations()).map((item) => item.id)).toEqual([conversationId]);
    expect((await fs.readdir(path.join(dataDir, "vaults"), { recursive: true })).some((name) => String(name).endsWith(`${conversationId}.json`))).toBe(true);
  });

  it("A-2 追问：前面的消息原样带回（含思考块的签名），只往后追加；document_index 跨全部消息数，出处对得上", async () => {
    const { service, fake, finished, setHandler } = await setup({ handler: () => sseResponse(claudeEvents({ thinking: true, texts: ["第一轮的回答。"] })) });
    const first = await service.ask({ question: "拜占庭容错是什么", scope: "vault" });
    const firstTurn = askResult(await finished(first.streamId)).turn;
    const firstDocs = firstTurn.contextCount;
    setHandler(() =>
      sseResponse(claudeEvents({ texts: [{ text: "goroutine 由调度器调度。", citations: [{ document_index: firstDocs, cited_text: "goroutine 由调度器调度" }] }] })),
    );
    const second = await service.ask({ conversationId: first.conversationId, question: "goroutine 怎么调度", scope: "vault" });
    const secondTurn = askResult(await finished(second.streamId)).turn;
    const body = fake.requests[1]?.body as { messages: Array<{ role: string; content: Array<Record<string, unknown>> }> };
    expect(body.messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(body.messages[1]?.content[0]).toMatchObject({ type: "thinking", signature: "sig-fake" });
    expect(body.messages[0]).toEqual((fake.requests[0]?.body as { messages: unknown[] }).messages[0]);
    expect(secondTurn.sources[0]).toMatchObject({ n: 1, path: "go/goroutine.md", title: "Go 并发" });
    const view = await service.conversation(first.conversationId ?? "");
    expect(view.turns.map((turn) => turn.question)).toEqual(["拜占庭容错是什么", "goroutine 怎么调度"]);
    expect(view.title).toBe("拜占庭容错是什么");
  });

  it("A-2 检索不到片段时照常问，说明一句；A-9 不读私有时私有片段不交给模型", async () => {
    const { service, fake, finished } = await setup({ ai: { excludePrivate: true }, handler: () => sseResponse(claudeEvents({ texts: ["好"] })) });
    const nothing = await service.ask({ question: "量子力学的薛定谔方程", scope: "vault" });
    expect(askResult(await finished(nothing.streamId)).turn.contextCount).toBe(0);
    const body = fake.requests[0]?.body as { messages: Array<{ content: Array<{ type: string; text?: string }> }> };
    expect(body.messages[0]?.content.map((block) => block.text)).toEqual(["（这次没有在知识库里检索到相关片段。）", "量子力学的薛定谔方程"]);
    const consensus = await service.ask({ question: "共识算法", scope: "vault" });
    await finished(consensus.streamId);
    expect(documentTitles(fake.requests[1])).not.toContain("私房笔记");
    expect(documentTitles(fake.requests[1]).length).toBeGreaterThan(0);
  });

  it("A-2 当前文章：整篇交给模型；同一篇、内容没变时不再重复给；私有且不读私有时拒绝", async () => {
    const { service, fake, finished, settings } = await setup({ handler: () => sseResponse(claudeEvents({ texts: ["好"] })) });
    const first = await service.ask({ question: "总结一下", scope: "doc", docPath: "chain/consensus.md" });
    await finished(first.streamId);
    expect(documentTitles(fake.requests[0])).toEqual(["共识算法"]);
    const again = await service.ask({ conversationId: first.conversationId, question: "再说说 PoW", scope: "doc", docPath: "chain/consensus.md" });
    await finished(again.streamId);
    expect(documentTitles(fake.requests[1])).toEqual([]);
    const last = (fake.requests[1]?.body as { messages: Array<{ content: Array<{ text?: string }> }> }).messages.at(-1);
    expect(last?.content[0]?.text).toContain("和前面给过的一样");
    // 编辑器里有没保存的修改：按界面给的正文问（内容变了，重新给一次）
    const edited = await service.ask({ question: "看看改过的", scope: "doc", docPath: "chain/consensus.md", docText: "还没保存的正文：PBFT 换成了 HotStuff。" });
    await finished(edited.streamId);
    const blocks = (fake.requests.at(-1)?.body as { messages: Array<{ content: Array<{ type: string; source?: { data?: string } }> }> }).messages.at(-1)?.content ?? [];
    expect(blocks.find((block) => block.type === "document")?.source?.data).toBe("还没保存的正文：PBFT 换成了 HotStuff。");
    settings.ai.excludePrivate = true;
    await expect(service.ask({ question: "看看", scope: "doc", docPath: "chain/secret.md" })).rejects.toThrow("不读取私有文章");
    await expect(service.ask({ question: "看看", scope: "doc" })).rejects.toThrow("没有打开文章");
  });

  it("A-2 全文索引还没建好时提问：等一会，等不到就说明（不当作「没有检索到」、不调模型）；先回流 ID，检索期间也能停", async () => {
    const { service, finished, fake } = await setup({ indexStatus: { ready: false, done: 3, total: 10 } });
    const started = await service.ask({ question: "共识算法", scope: "vault" });
    expect(await finished(started.streamId)).toMatchObject({ type: "error", code: "busy", message: "全文索引还在建立（已处理 3/10），建好了再问" });
    expect(fake.requests).toEqual([]);
    // 停止：检索（这里是等索引）期间也停得下来
    const stopped = await service.ask({ question: "共识算法", scope: "vault" });
    service.stop(stopped.streamId);
    expect(await finished(stopped.streamId)).toMatchObject({ type: "error", code: "cancelled" });
    expect(fake.requests).toEqual([]);
  });

  it("A-2 被安全策略拒绝：报原因，这一轮不记；对话还能接着问（第一轮出错的新对话也留着）", async () => {
    const { service, finished, setHandler } = await setup({
      handler: () => sseResponse(claudeEvents({ texts: [], stopReason: "refusal", stopDetails: { category: "cyber", explanation: "涉及恶意软件" } })),
    });
    const refused = await service.ask({ question: "写个病毒", scope: "vault" });
    expect(await finished(refused.streamId)).toMatchObject({ type: "error", code: "ai_refused", message: "模型拒绝回答：涉及恶意软件" });
    expect(await service.conversations()).toEqual([]);
    setHandler(() => sseResponse(claudeEvents({ texts: ["换个问题就好"] })));
    const retry = await service.ask({ conversationId: refused.conversationId, question: "共识算法", scope: "vault" });
    expect(askResult(await finished(retry.streamId)).conversationId).toBe(refused.conversationId);
    expect((await service.conversation(refused.conversationId ?? "")).turns).toHaveLength(1);
  });

  it("A-2 停止：已经生成的文字保留（思考块不留）；一个字还没生成就停止的不记；同一个对话正在答时不能再问", async () => {
    const { service, events, fake, finished, setHandler } = await setup({
      handler: () => sseResponse(claudeEvents({ thinking: true, texts: ["第一句。", "第二句。", "第三句。"], pieces: 1 }), 40),
    });
    const running = await service.ask({ question: "共识算法", scope: "vault" });
    await expect(service.ask({ conversationId: running.conversationId, question: "再问", scope: "vault" })).rejects.toMatchObject({ code: "busy" });
    for (let tries = 0; tries < 200 && !events.some((event) => event.type === "delta"); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    service.stop(running.streamId);
    const turn = askResult(await finished(running.streamId)).turn;
    expect(turn.stopped).toBe(true);
    expect(turn.answer.map((part) => part.text).join("")).toMatch(/^第一句。/);
    setHandler(() => sseResponse(claudeEvents({ texts: ["下一轮"] })));
    const next = await service.ask({ conversationId: running.conversationId, question: "接着问", scope: "vault" });
    await finished(next.streamId);
    const assistant = (fake.requests[1]?.body as { messages: Array<{ role: string; content: Array<{ type: string }> }> }).messages[1];
    expect(assistant?.content.map((block) => block.type)).toEqual(["text"]);
    setHandler(() => sseResponse(claudeEvents({ thinking: true, texts: ["很慢的回答"] }), 200));
    const early = await service.ask({ question: "共识算法", scope: "vault" });
    service.stop(early.streamId);
    expect(await finished(early.streamId)).toMatchObject({ type: "error", code: "cancelled" });
  });

  it("A-2 中途换了模型：存下的助手消息去掉回退块之前的思考块，回退块留在原位；用量旁边是回答的模型", async () => {
    const { service, fake, finished, setHandler } = await setup({
      handler: () =>
        sseResponse(claudeEvents({ thinking: true, texts: ["前一半，", "后一半。"], fallbackBefore: { index: 1, from: "claude-opus-5-5", to: "claude-opus-5" }, model: "claude-opus-5" })),
    });
    const first = await service.ask({ question: "共识算法", scope: "vault" });
    expect(askResult(await finished(first.streamId)).turn.model).toBe("claude-opus-5");
    setHandler(() => sseResponse(claudeEvents({ texts: ["好"] })));
    const second = await service.ask({ conversationId: first.conversationId, question: "继续", scope: "vault" });
    await finished(second.streamId);
    const assistant = (fake.requests[1]?.body as { messages: Array<{ content: Array<{ type: string }> }> }).messages[1];
    expect(assistant?.content.map((block) => block.type)).toEqual(["text", "fallback", "text"]);
  });

  it("A-6 存为文章：私有，问题作二级标题，引用标记、出处的相对链接；A-11 删除对话", async () => {
    const answer: ScriptedAnswer = { texts: [{ text: "PBFT 能容忍三分之一。", citations: [{ document_index: 0, cited_text: "PBFT 能容忍三分之一的恶意节点" }] }] };
    const { service, finished, vault } = await setup({ handler: () => sseResponse(claudeEvents(answer)) });
    const { streamId, conversationId = "" } = await service.ask({ question: "拜占庭容错", scope: "vault" });
    await finished(streamId);
    const saved = await service.saveAsDoc({ conversationId, title: "关于 PBFT", section: "go" });
    expect(saved.path).toBe("go/关于-PBFT.md");
    const raw = await fs.readFile(path.join(vault, "docs", "go", "关于-PBFT.md"), "utf8");
    expect(raw).toContain("draft: true");
    expect(raw).toContain("## 拜占庭容错");
    expect(raw).toContain("PBFT 能容忍三分之一。[1]");
    expect(raw).toContain("1. [共识算法 › 拜占庭容错](../chain/consensus.md)");
    await service.deleteConversation(conversationId);
    expect(await service.conversations()).toEqual([]);
    await expect(service.conversation(conversationId)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.conversation("../../etc")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("A-1 没填密钥时说明去哪儿填", async () => {
    const { service, dataDir } = await setup();
    await new SecretStore(dataDir, fakeCipher).clear("anthropic");
    await expect(service.ask({ question: "x", scope: "vault" })).rejects.toMatchObject({ code: "not_configured", message: expect.stringContaining("设置的「AI」页") });
  });
});

describe("写作辅助、整理建议（A-4、A-5，docs/architecture.md 7.3 节）", () => {
  it("A-4 结构化输出 { text }；交给模型的有动作、标题、选中的文字、前后文（各 1500 字）；不显示中间过程", async () => {
    const { service, events, fake, finished } = await setup({ handler: () => sseResponse(claudeJson({ text: "润色后的文字" })) });
    const { streamId } = await service.assist({ action: "polish", docPath: "chain/consensus.md", selection: "原来的文字", before: `${"前".repeat(2000)}紧挨着`, after: `紧跟着${"后".repeat(2000)}` });
    expect(await finished(streamId)).toMatchObject({ type: "done", result: { kind: "assist", text: "润色后的文字", model: "claude-opus-5-5" } });
    expect(events.some((event) => event.type === "delta")).toBe(false);
    const body = fake.requests[0]?.body as { max_tokens: number; output_config: unknown; messages: Array<{ content: string }> };
    expect(body.max_tokens).toBe(32_000);
    expect(body.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema", schema: { required: ["text"] } } });
    const prompt = body.messages[0]?.content ?? "";
    expect(prompt).toContain("动作：润色");
    expect(prompt).toContain("文章标题：共识算法");
    expect(prompt).toContain("<选中的文字>\n原来的文字\n</选中的文字>");
    expect(prompt).toContain("前".repeat(1491) + "紧挨着");
    expect(prompt).not.toContain("前".repeat(1500));
    expect(prompt).toContain("紧跟着");
  });

  it("A-4 续写、总结全文不用选中；别的动作要选中；按我的要求改要写要求；A-9 私有时拒绝", async () => {
    const { service, fake, finished, settings } = await setup({ handler: () => sseResponse(claudeJson({ text: "接着写的" })) });
    const next = await service.assist({ action: "continue", docPath: "chain/consensus.md", selection: "", before: "前文", after: "后文" });
    await finished(next.streamId);
    expect((fake.requests[0]?.body as { messages: Array<{ content: string }> }).messages[0]?.content).toContain("<光标在这里/>");
    const summary = await service.assist({ action: "summarizeDoc", docPath: "chain/consensus.md", selection: "", before: "", after: "" });
    await finished(summary.streamId);
    expect((fake.requests[1]?.body as { messages: Array<{ content: string }> }).messages[0]?.content).toContain("<全文>");
    await expect(service.assist({ action: "shorten", docPath: "chain/consensus.md", selection: " ", before: "", after: "" })).rejects.toThrow("要先选中");
    await expect(service.assist({ action: "custom", docPath: "chain/consensus.md", selection: "x", before: "", after: "" })).rejects.toThrow("要写一句要求");
    settings.ai.excludePrivate = true;
    await expect(service.assist({ action: "polish", docPath: "chain/secret.md", selection: "x", before: "", after: "" })).rejects.toThrow("不读取私有文章");
  });

  it("A-5 整理建议：交给模型已有的标签、目录列表；目录不是已有的就不给；标签去重", async () => {
    const { service, fake, setHandler } = await setup({
      handler: () => sseResponse(claudeJson({ title: "共识算法入门", tags: ["区块链", "共识", "共识"], description: "讲 PBFT 和 PoW。", section: "Chain/" })),
    });
    const suggestion = await service.organize("chain/consensus.md");
    expect(suggestion).toMatchObject({
      title: { current: "共识算法", suggested: "共识算法入门" },
      tags: { current: ["区块链"], suggested: ["区块链", "共识"] },
      description: { current: "", suggested: "讲 PBFT 和 PoW。" },
      section: { current: "chain", suggested: "chain" },
    });
    const prompt = (fake.requests[0]?.body as { max_tokens: number; messages: Array<{ content: string }> }).messages[0]?.content ?? "";
    expect(prompt).toContain("已有的标签（按文章数从多到少）：");
    expect(prompt).toContain("- go — Go");
    expect((fake.requests[0]?.body as { max_tokens: number }).max_tokens).toBe(16_000);
    setHandler(() => sseResponse(claudeJson({ title: "x", tags: [], description: "", section: "没有这个目录" })));
    expect((await service.organize("chain/consensus.md")).section.suggested).toBeNull();
    await expect(service.organize("chain/_index.md")).rejects.toThrow("只有文章");
  });
});

describe("密钥、向量、语义搜索（A-1、A-8、S-7）", () => {
  it("A-1 测试密钥：Anthropic 查模型，向量服务生成一个很短的向量；状态只说填没填", async () => {
    const { service } = await setup({
      voyage: true,
      handler: (request) =>
        request.url.includes("/v1/models/") ? jsonResponse(200, { id: "claude-opus-5-5", type: "model" }) : voyageResponse(["测试"], () => [0.1, 0.2, 0.3]),
    });
    expect(await service.testSecret("anthropic")).toEqual({ ok: true, message: "密钥可以用，模型 claude-opus-5-5 可以调用" });
    expect(await service.testSecret("voyage")).toEqual({ ok: true, message: "密钥可以用，向量的维数是 3" });
    expect(await service.status()).toMatchObject({ keys: { anthropic: true, voyage: true }, vectors: null, semanticReady: false });
    await service.clearSecret("voyage");
    expect((await service.testSecret("voyage")).ok).toBe(false);
  });

  it("A-1 测试密钥用设置窗口里还没保存的模型、接口地址", async () => {
    const { service, fake } = await setup({
      voyage: true,
      handler: (request) =>
        request.url.includes("/v1/models/") ? jsonResponse(200, { id: "claude-sonnet-5-5", type: "model" }) : voyageResponse(["测试"], () => [0.1, 0.2]),
    });
    expect(await service.testSecret("anthropic", { model: "claude-sonnet-5-5" })).toEqual({ ok: true, message: "密钥可以用，模型 claude-sonnet-5-5 可以调用" });
    expect(fake.requests.at(-1)?.url).toContain("/v1/models/claude-sonnet-5-5");
    await service.testSecret("voyage", { embedModel: "voyage-4-lite", embedBaseUrl: "https://api.voyageai.com/v1/" });
    expect(fake.requests.at(-1)?.url).toBe("https://api.voyageai.com/v1/embeddings");
    expect((fake.requests.at(-1)?.body as { model: string }).model).toBe("voyage-4-lite");
  });

  it("S-7 同一个查询的向量只请求一次（开着「语义」开关打字、索引更新后重搜时不重复花额度）", async () => {
    const queries: string[] = [];
    const handler: Handler = (request) => {
      const body = request.body as { input: string[]; input_type?: string };
      if (body.input_type === "query") {
        queries.push(...body.input);
      }
      return voyageResponse(body.input, (text) => fakeVector(text, 8));
    };
    const { service } = await setup({ voyage: true, handler });
    await runJob("backup", (context) => service.runEmbedJob(context));
    await service.semantic("调度器", 5);
    await service.semantic("调度器", 5);
    await service.semantic("共识", 5);
    expect(queries).toEqual(["调度器", "共识"]);
  });

  it("A-8 生成向量：分批、写盘、进度写进结果；再跑只处理变了的；换了模型全部重新生成；S-7 语义搜索标出命中方式", async () => {
    const inputs: string[][] = [];
    const handler: Handler = (request) => {
      const body = request.body as { input: string[] };
      inputs.push(body.input);
      return voyageResponse(body.input, (text) => fakeVector(text, 16));
    };
    const { service, settings, vault, index } = await setup({ voyage: true, handler });
    const job = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(job.status, job.message ?? "").toBe("success");
    const total = inputs.flat().length;
    expect(job.result.embed).toEqual({ done: total, total });
    expect(inputs.flat().some((text) => text.startsWith("共识算法 › 拜占庭容错\n\n"))).toBe(true);
    expect(await service.status()).toMatchObject({ vectors: { model: "voyage-4-large", count: total }, semanticReady: true });
    // 什么都没变：不再生成
    inputs.length = 0;
    await runJob("backup", (context) => service.runEmbedJob(context));
    expect(inputs.flat()).toEqual([]);
    // 改了一篇：只生成它
    await fs.writeFile(path.join(vault, "docs", "go", "goroutine.md"), "---\ntitle: Go 并发\n---\n\ngoroutine 由调度器按 GMP 模型调度。\n");
    await runJob("backup", (context) => service.runEmbedJob(context));
    expect(inputs.flat()).toEqual(["Go 并发\n\ngoroutine 由调度器按 GMP 模型调度。"]);
    // 语义搜索：字面、语义合并
    await index.update({ changed: ["go/goroutine.md"], removed: [], bulk: false });
    const hits = await service.semantic("goroutine", 5);
    expect(hits.find((hit) => hit.path === "go/goroutine.md")?.match).toBe("both");
    // 换了模型：状态提示，生成时清空重来
    settings.ai.embedModel = "voyage-4";
    expect(await service.status()).toMatchObject({ vectorModelChanged: true, semanticReady: false });
    inputs.length = 0;
    const redo = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(redo.logs.map((line) => line.text).join("\n")).toContain("向量模型换了");
    expect(inputs.flat()).toHaveLength(total);
  });

  it("A-8 生成到一半失败：已经生成的批次留着，下次接着做；A-9 不读私有时私有片段不生成", async () => {
    let calls = 0;
    const handler: Handler = (request) => {
      calls += 1;
      const body = request.body as { input: string[] };
      // 422：不重试、也不拆批（400 会拆成两半再试，见下一个测试）
      return calls === 2 ? jsonResponse(422, { detail: "坏了" }) : voyageResponse(body.input);
    };
    const files: Record<string, string> = { "docs/a/_index.md": "---\ntitle: A\n---\n" };
    for (let doc = 0; doc < 120; doc += 1) {
      files[`docs/a/n${doc}.md`] = `---\ntitle: 第 ${doc} 篇${doc === 0 ? "\ndraft: true" : ""}\n---\n\n正文 ${doc}\n`;
    }
    const { service } = await setup({ files, voyage: true, handler, ai: { excludePrivate: true } });
    const failed = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(failed.status).toBe("failed");
    expect(failed.message).toContain("向量服务拒绝了请求");
    expect((await service.status()).vectors?.count).toBe(100);
    const finished = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(finished.status).toBe("success");
    // 120 篇文章 + 1 个目录页，私有的那篇不算
    expect((await service.status()).vectors?.count).toBe(120);
  });

  it("A-8 一批被拒（400：按字数估的 token 数不准，超了上限）时拆成两半再试，直到一段一批", async () => {
    const sizes: number[] = [];
    const handler: Handler = (request) => {
      const body = request.body as { input: string[] };
      sizes.push(body.input.length);
      return body.input.length > 3 ? jsonResponse(400, { detail: "too many tokens" }) : voyageResponse(body.input);
    };
    const files: Record<string, string> = { "docs/a/_index.md": "---\ntitle: A\n---\n" };
    for (let doc = 0; doc < 9; doc += 1) {
      files[`docs/a/n${doc}.md`] = `---\ntitle: 第 ${doc} 篇\n---\n\n正文 ${doc}\n`;
    }
    const { service } = await setup({ files, voyage: true, handler });
    const job = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(job.status).toBe("success");
    expect((await service.status()).vectors?.count).toBe(10);
    // 10 个一批被拒 → 5、5 → 3、2、3、2
    expect(sizes).toEqual([10, 5, 3, 2, 5, 3, 2]);
  });

  it("A-8 生成过以后，文章改了在后台补上它的向量", async () => {
    const inputs: string[][] = [];
    const handler: Handler = (request) => {
      const body = request.body as { input: string[] };
      inputs.push(body.input);
      return voyageResponse(body.input);
    };
    const { service, vault } = await setup({ voyage: true, handler });
    await runJob("backup", (context) => service.runEmbedJob(context));
    inputs.length = 0;
    await fs.writeFile(path.join(vault, "docs", "go", "goroutine.md"), "---\ntitle: Go 并发\n---\n\n改过的内容。\n");
    service.scheduleEmbedUpdate(["go/goroutine.md"]);
    for (let tries = 0; tries < 200 && inputs.length === 0; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(inputs.flat()).toEqual(["Go 并发\n\n改过的内容。"]);
  });

  it("A-8 退出时停掉进行中的后台补向量、等它收尾：请求被中止，向量不改（不留半截）", async () => {
    let embedRequests = 0;
    let hold = false;
    const handler: Handler = (request) => {
      const body = request.body as { input: string[] };
      embedRequests += 1;
      // 放开时照常回；hold 时一直不回，等中止
      return hold ? new Promise<Response>(() => undefined) : voyageResponse(body.input);
    };
    const { service, vault, fake, dataDir } = await setup({ voyage: true, handler });
    await runJob("backup", (context) => service.runEmbedJob(context));
    const before = (await service.status()).vectors?.count;
    hold = true;
    const requestsBefore = embedRequests;
    await fs.writeFile(path.join(vault, "docs", "go", "goroutine.md"), "---\ntitle: Go 并发\n---\n\n改过的内容。\n\n## 新小节\n\n又一段。\n");
    service.scheduleEmbedUpdate(["go/goroutine.md"]);
    for (let tries = 0; tries < 200 && embedRequests === requestsBefore; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(embedRequests).toBe(requestsBefore + 1);
    await service.close();
    expect(fake.requests.at(-1)?.signal?.aborted).toBe(true);
    // 关了以后不再安排新的后台补向量
    service.scheduleEmbedUpdate(["go/goroutine.md"]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(embedRequests).toBe(requestsBefore + 1);
    const reopened = new VectorStore();
    await reopened.open(path.join(dataDir, "vaults", await vaultId(await fs.realpath(vault)), "vectors"));
    expect(reopened.info()?.count).toBe(before);
  });

  it("A-8 后台核对全部：只给原来就有向量的文章补，任务没做完剩下的留给任务；任务开始时停下后台那次", async () => {
    const inputs: string[][] = [];
    let calls = 0;
    let hold = false;
    const handler: Handler = (request) => {
      const body = request.body as { input: string[] };
      calls += 1;
      inputs.push(body.input);
      if (hold) {
        return new Promise<Response>(() => undefined);
      }
      return calls === 2 ? jsonResponse(422, { detail: "坏了" }) : voyageResponse(body.input);
    };
    const files: Record<string, string> = { "docs/a/_index.md": "---\ntitle: A\n---\n" };
    for (let doc = 0; doc < 120; doc += 1) {
      files[`docs/a/n${doc}.md`] = `---\ntitle: 第 ${doc} 篇\n---\n\n正文 ${doc}\n`;
    }
    const { service, vault, dataDir, fake } = await setup({ files, voyage: true, handler });
    expect((await runJob("backup", (context) => service.runEmbedJob(context))).status).toBe("failed");
    expect((await service.status()).vectors?.count).toBe(100);
    const index = JSON.parse(
      await fs.readFile(path.join(dataDir, "vaults", await vaultId(await fs.realpath(vault)), "vectors", "chunks.json"), "utf8"),
    ) as { entries: Array<{ path: string }> };
    const embedded = index.entries[5]?.path ?? "";
    const wait = async (done: () => boolean) => {
      for (let tries = 0; tries < 300 && !done(); tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    // 改了一篇有向量的，再核对全部：只请求这一篇；没生成过的 20 个不在后台补
    await fs.writeFile(path.join(vault, "docs", embedded), "---\ntitle: 改过\n---\n\n改过的正文\n");
    inputs.length = 0;
    const before = calls;
    service.scheduleEmbedUpdate("all");
    await wait(() => calls > before);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(inputs).toEqual([["改过\n\n改过的正文"]]);
    expect((await service.status()).vectors?.count).toBe(100);

    // 后台在补（请求卡住）时开始任务：后台那次被停下，任务照常把剩下的做完
    hold = true;
    await fs.writeFile(path.join(vault, "docs", embedded), "---\ntitle: 又改了\n---\n\n又改了的正文\n");
    const held = calls;
    service.scheduleEmbedUpdate([embedded]);
    await wait(() => calls > held);
    const heldRequest = fake.requests.at(-1);
    hold = false;
    const started = Date.now();
    const job = await runJob("backup", (context) => service.runEmbedJob(context));
    expect(job.status).toBe("success");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(heldRequest?.signal?.aborted).toBe(true);
    expect((await service.status()).vectors?.count).toBe(121);
  });

  it("A-2 流的事件在 ask 返回之后才推：界面先拿到流 ID 再收事件", async () => {
    const { service, events, finished } = await setup({ handler: () => jsonResponse(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }) });
    const started = await service.ask({ question: "共识算法", scope: "vault" });
    expect(events.filter((event) => event.streamId === started.streamId)).toEqual([]);
    expect(await finished(started.streamId)).toMatchObject({ type: "error", code: "ai_error" });
  });
});
