import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiService } from "../../src/ai/service.ts";
import type { McpServer } from "../../src/ai/tools.ts";
import { AI_TOOLS, type AiStreamEvent, type AiStreamResult, type AiTool } from "../../src/contract/ai.ts";
import { defaultSettings, type Settings } from "../../src/contract/settings.ts";
import { silentLogger } from "../../src/logger.ts";
import { readDoc } from "../../src/vault/docs.ts";
import { GUIDE_FILE, readGuide } from "../../src/vault/guide.ts";
import { buildTree } from "../../src/vault/tree.ts";
import { cleanupTempDirs, fakeAiTool, makeVault, tempDir, writeFiles } from "../helpers.ts";

/**
 * 应用内的 AI（docs/architecture.md 第 7 节）：AI 工具是假的（test/fixtures/fake-ai-cli.mjs，按参数假装是三个工具之一），
 * 它记下每次拉起的参数、提示词和接的知识库（FAKE_AI_LOG），怎么回由 FAKE_AI_SCRIPT 指的文件定。不调真工具，
 * 也不拉起知识库的 MCP 服务（应用给的命令在这里是假的，只看它原样交到了工具手里）。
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
  "docs/go/_index.md": "---\ntitle: Go\n---\n",
  "docs/go/goroutine.md": "---\ntitle: Go 并发\ntags: [Go]\n---\n\ngoroutine 由调度器调度。\n",
};

/** 应用给的知识库 MCP 服务（假的命令：假工具只记下它，不拉起） */
const MCP_SERVER: McpServer = { command: "sololog-app", args: ["sololog-mcp.mjs"], env: { ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: "应用数据目录" } };

interface Call {
  tool: AiTool;
  web: boolean;
  mcp: McpServer | null;
  args: string[];
  prompt: string;
  patch?: string;
}

type Reply = Record<string, unknown>;

async function setup(options: { tool?: AiTool; toolPath?: string } = {}) {
  const vault = await makeVault(FILES);
  const dataDir = await tempDir("data");
  const dir = await tempDir("fake-ai");
  const scriptFile = path.join(dir, "script.json");
  const logFile = path.join(dir, "calls.jsonl");
  process.env.FAKE_AI_SCRIPT = scriptFile;
  process.env.FAKE_AI_LOG = logFile;
  const settings: Settings = { ...defaultSettings(), vaultPath: vault, ai: { tool: options.tool ?? "claude" } };
  const events: AiStreamEvent[] = [];
  const service = new AiService({
    dataDir,
    logger: silentLogger,
    settings: () => settings,
    vaultRoot: () => fs.realpath(vault),
    readDoc: (root, docPath) => readDoc(root, docPath),
    guide: readGuide,
    tree: (root) => buildTree(path.join(root, "docs"), { logger: silentLogger }),
    emit: (event) => events.push(event),
    mcpServer: MCP_SERVER,
    toolPath: options.toolPath ?? (await fakeAiTool()),
  });
  services.push(service);
  /** 等某个流的结束事件（done 或 error） */
  const finished = async (streamId: string): Promise<AiStreamEvent> => {
    for (let tries = 0; tries < 1000; tries += 1) {
      const end = events.find((event) => event.streamId === streamId && (event.type === "done" || event.type === "error"));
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
  /** 问答时交给工具的知识库：应用给的命令，加上这个仓库、只读 */
  const notes = async (): Promise<McpServer> => ({ ...MCP_SERVER, args: [...MCP_SERVER.args, "--vault", await fs.realpath(vault), "--read-only"] });
  return { service, events, finished, reply, calls, notes, settings, vault, dataDir };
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

describe("AI-03 模型与思考强度", () => {
  it("AI-03 日常读取复用清单，测试时重新探测并显示本次客户端版本", async () => {
    const {service} = await setup();
    const first = await service.status();
    try {
      vi.stubEnv("FAKE_AI_VERSION","8.0.1");
      expect(await service.status()).toEqual(first);
      const result = await service.test("dsh", {model:"deepseek-v4-pro",effort:"max"});
      expect(result.message).toContain("DeepSeek Harness 8.0.1");
      expect((await service.status()).tools[2]?.version).toBe("8.0.1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("AI-03 使用新型号自身的档位，拒绝越级和排除项，DeepSeek 临时关闭思考", async () => {
    const { service, settings, calls, finished } = await setup();
    settings.ai = {tool:"codex",model:"codex-local-test",effort:"xhigh"};
    const turn = askResult(await finished((await service.ask({question:"新型号",mode:"ask"})).streamId)).turn;
    expect(turn).toMatchObject(settings.ai);
    for (const effort of ["medium","max","ultra","persistent","unknown"]) {
      await expect(service.ask({question:"档位不匹配",mode:"ask",effort})).rejects.toMatchObject({code:"bad_request"});
    }
    settings.ai = {tool:"dsh",model:"deepseek-v4-pro",effort:"max"};
    const answer = await service.ask({question:"临时关闭",mode:"ask",effort:"off"});
    expect(askResult(await finished(answer.streamId)).turn.effort).toBe("off");
    const log = await calls();
    expect(log).toHaveLength(2);
    expect(log[0]?.args.join(" ")).toContain("model_reasoning_effort=xhigh");
    expect(log[1]?.patch).toContain('model: "deepseek-v4-pro"');
    expect(log[1]?.patch).toContain('reasoningEffort: "off"');
  });

  it("客户端默认和未指定强度的模型都不传强度，测试也拒绝不支持的组合", async () => {
    const { service, settings, calls, finished } = await setup();
    expect(await service.test("dsh", { model: "deepseek-flash", effort: "medium" })).toMatchObject({ ok: false });
    settings.ai = { tool: "codex" };
    await expect(service.ask({ question: "问", mode: "ask", effort: "low" })).rejects.toMatchObject({ code: "bad_request" });
    const first = askResult(await finished((await service.ask({ question: "一", mode: "ask" })).streamId));
    expect(first.turn).not.toHaveProperty("effort");
    settings.ai = { tool: "dsh", model: "deepseek-flash" };
    const second = askResult(await finished((await service.ask({ question: "二", mode: "ask" })).streamId));
    expect(second.turn).toMatchObject(settings.ai);
    expect(second.turn).not.toHaveProperty("effort");
    const commands = await calls();
    expect(commands).toHaveLength(2);
    for (const call of commands) expect(call.args.join(" ")).not.toMatch(/effort|--model/);
  });

  it("提问时固定设置，临时档位只影响这一轮，换设置后仍能读到这两轮的原档位", async () => {
    const { service, settings, calls, finished } = await setup();
    const ai = { tool: "codex", model: "gpt-6.3-astra", effort: "medium" } as const;
    settings.ai = ai;
    const first = askResult(await finished((await service.ask({ question: "一", mode: "ask", effort: "high" })).streamId));
    expect(first.turn).toMatchObject({ ...ai, effort: "high" });
    const second = service.ask({ question: "二", mode: "ask", conversationId: first.conversationId });
    settings.ai = { tool: "dsh" };
    expect(askResult(await finished((await second).streamId)).turn).toMatchObject(ai);
    expect((await service.conversation(first.conversationId)).turns).toMatchObject([{ ...ai, effort: "high" }, ai]);
    const [one, two] = await calls();
    expect(one?.args.join(" ")).toContain("--model gpt-6.3-astra");
    expect(one?.args.join(" ")).toContain("-c model_reasoning_effort=high");
    expect(two?.args.join(" ")).toContain("-c model_reasoning_effort=medium");
  });

  it("测试用所选配置，问答、划词翻译和整理用已保存配置。未核实的档位不启动工具", async () => {
    const { service, settings, calls, finished, reply } = await setup();
    settings.ai = { tool: "claude", model: "claude-opus-5-5", effort: "low" };
    expect((await service.test("codex", { model: "gpt-6.3-astra", effort: "medium" })).message).toContain("gpt-6.3-astra");
    await finished((await service.ask({ question: "一", mode: "ask" })).streamId);
    await finished((await service.translate("你好")).streamId);
    await reply({ text: '{"title":"并发","section":"go"}' });
    await service.organize("go/goroutine.md");
    settings.ai = { tool: "dsh", model: "deepseek-flash" };
    await expect(service.ask({ question: "二", mode: "ask", effort: "medium" })).rejects.toMatchObject({ code: "bad_request" });
    const [test, ...others] = await calls();
    expect(test?.args.join(" ")).toContain("-c model_reasoning_effort=medium");
    expect(test?.web).toBe(false);
    expect(others).toHaveLength(3);
    for (const call of others) {
      expect(call.web).toBe(true);
      expect(call.args.join(" ")).toContain("--model claude-opus-5-5 --effort low");
    }
  });
});

describe("问答（A-2、A-3，docs/architecture.md 7.2 节）", () => {
  it("A-2 提示词写上正在看的文章（标题、路径），问题在最后，不预先放知识库的内容；交给工具只读的知识库；流式推文字；这一轮是一整段回答，带用量、工具；对话存下来", async () => {
    const { service, events, finished, reply, calls, notes, dataDir } = await setup();
    const answer = "PBFT 能容忍三分之一的恶意节点，见 [共识算法](chain/consensus.md#拜占庭容错)。";
    await reply({ text: answer, pieces: 4 });
    const { streamId, conversationId } = await service.ask({ question: "拜占庭容错是怎么回事？", mode: "ask", doc: { path: "chain/consensus.md", title: "共识算法" } });
    const turn = askResult(await finished(streamId)).turn;
    expect(deltas(events, streamId)).toBe(answer);
    const [call] = await calls();
    expect(call?.tool).toBe("claude");
    expect(call?.web).toBe(true);
    expect(call?.mcp).toEqual(await notes());
    expect(call?.prompt).toContain("search_notes");
    expect(call?.prompt).toContain("他现在正在看的文章：《共识算法》，路径 chain/consensus.md。");
    expect(call?.prompt).not.toContain("PBFT 能容忍三分之一的恶意节点，是一种");
    expect(call?.prompt.trimEnd().endsWith("<问题>\n拜占庭容错是怎么回事？\n</问题>")).toBe(true);
    expect(turn).toMatchObject({ question: "拜占庭容错是怎么回事？", mode: "ask", stopped: false, tool: "claude", model: "claude-opus-5-5" });
    // 回答原样一整段：不拆引用编号，不另列出处
    expect(turn.answer).toEqual([{ text: answer, cites: [] }]);
    expect([turn.sources, turn.webSources]).toEqual([[], []]);
    expect(turn.usage).toEqual({ input: 125, output: 30 });
    expect((await service.conversations()).map((item) => item.id)).toEqual([conversationId]);
    const files = await fs.readdir(path.join(dataDir, "vaults"), { recursive: true });
    const file = files.map(String).find((name) => name.endsWith(`${conversationId}.json`)) ?? "";
    expect(JSON.parse(await fs.readFile(path.join(dataDir, "vaults", file), "utf8"))).toMatchObject({ version: 2, id: conversationId, turns: [{ id: turn.id }] });
  });

  it("A-2 没打开文章时不写正在看的文章", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "好" });
    await finished((await service.ask({ question: "随便聊聊", mode: "ask" })).streamId);
    const [none] = await calls();
    expect(none?.prompt).not.toContain("他现在正在看");
  });

  it("A-2 正在做什么：查知识库带关键词、读文章带路径、上网带搜索词，经 ai.event 推 activity（带流 ID），每次调完回到思考", async () => {
    const { service, events, finished, reply } = await setup();
    await reply({ text: "查到了。", notes: "共识算法", read: "chain/consensus.md", search: "PBFT 2026" });
    const { streamId } = await service.ask({ question: "最近怎么样？", mode: "ask" });
    await finished(streamId);
    expect(events.filter((event) => event.type === "activity").map((event) => (event.type === "activity" ? event.activity : null))).toEqual([
      { kind: "notes", query: "共识算法" },
      { kind: "thinking" },
      { kind: "read", path: "chain/consensus.md" },
      { kind: "thinking" },
      { kind: "search", query: "PBFT 2026" },
      { kind: "thinking" },
    ]);
    expect(events.find((event) => event.type === "activity")?.streamId).toBe(streamId);
  });

  it("A-2 追问：前面的问答放进提示词；不用工具的会话续接", async () => {
    const { service, finished, reply, calls } = await setup();
    await reply({ text: "第一轮的回答。" });
    const first = await service.ask({ question: "拜占庭容错是什么", mode: "ask" });
    await finished(first.streamId);
    await reply({ text: "goroutine 由调度器调度。" });
    const second = await service.ask({ conversationId: first.conversationId, question: "goroutine 怎么调度", mode: "ask" });
    await finished(second.streamId);
    const prompt = (await calls())[1]?.prompt ?? "";
    expect(prompt).toContain("<之前的对话>\n用户：拜占庭容错是什么\n助手：第一轮的回答。\n</之前的对话>");
    expect((await calls())[1]?.args).not.toContain("--resume");
    const view = await service.conversation(first.conversationId ?? "");
    expect(view.turns.map((turn) => turn.question)).toEqual(["拜占庭容错是什么", "goroutine 怎么调度"]);
    expect(view.title).toBe("拜占庭容错是什么");
  });

  it("A-2 出错（没登录、额度用完）：报工具说的原因，这一轮不记；对话还能接着问（第一轮出错的新对话也留着）", async () => {
    const { service, finished, reply } = await setup();
    await reply({ error: "Not logged in · Please run /login" });
    const failed = await service.ask({ question: "共识算法", mode: "ask" });
    expect(await finished(failed.streamId)).toMatchObject({ type: "error", code: "ai_error", message: "Claude Code 出错：Not logged in · Please run /login" });
    expect(await service.conversations()).toEqual([]);
    await reply({ text: "好了" });
    const retry = await service.ask({ conversationId: failed.conversationId, question: "共识算法", mode: "ask" });
    expect(askResult(await finished(retry.streamId)).conversationId).toBe(failed.conversationId);
    expect((await service.conversation(failed.conversationId ?? "")).turns).toHaveLength(1);
  });

  it("A-2 停止：已经生成的文字保留（记进对话）；一个字还没生成就停止的不记；同一个对话正在答时不能再问", async () => {
    const { service, events, finished, reply } = await setup();
    await reply({ text: "第一句。第二句。第三句。", pieces: 3, delayMs: 300 });
    const running = await service.ask({ question: "共识算法", mode: "ask" });
    await expect(service.ask({ conversationId: running.conversationId, question: "再问", mode: "ask" })).rejects.toMatchObject({ code: "busy" });
    for (let tries = 0; tries < 500 && !deltas(events, running.streamId); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    service.stop(running.streamId);
    const turn = askResult(await finished(running.streamId)).turn;
    expect(turn.stopped).toBe(true);
    expect(turn.answer.map((part) => part.text).join("")).toBe(deltas(events, running.streamId));
    expect((await service.conversation(running.conversationId ?? "")).turns).toHaveLength(1);
    await reply({ text: "很慢的回答", silentMs: 3000 });
    const early = await service.ask({ question: "共识算法", mode: "ask" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    service.stop(early.streamId);
    expect(await finished(early.streamId)).toMatchObject({ type: "error", code: "cancelled" });
    expect(await service.conversations()).toHaveLength(1);
  });

  it("A-2 Codex 不逐字给：没有 delta，整段到了一起交出；没有模型名", async () => {
    const { service, events, finished, reply } = await setup({ tool: "codex" });
    await reply({ text: "整段的回答。" });
    const { streamId } = await service.ask({ question: "共识算法", mode: "ask" });
    const turn = askResult(await finished(streamId)).turn;
    expect(deltas(events, streamId)).toBe("");
    expect(turn).toMatchObject({ tool: "codex", usage: { input: 1000, output: 20 }, answer: [{ text: "整段的回答。", cites: [] }] });
    expect(turn).not.toHaveProperty("model");
  });

  it("A-1 设置里选的工具没找到：报 command_not_found，说是哪个工具", async () => {
    const { service } = await setup({ tool: "dsh", toolPath: path.join(await tempDir("none"), "没有.cmd") });
    await expect(service.ask({ question: "x", mode: "ask" })).rejects.toMatchObject({
      code: "command_not_found",
      message: expect.stringContaining("没找到 DeepSeek Harness 的命令 dsh"),
    });
    expect((await service.status()).tools.every((tool) => tool.path === null)).toBe(true);
  });

  it("A-6 生成私有文章待办，问题作二级标题，链接相对 docs/；A-11 删除对话", async () => {
    const { service, finished, reply } = await setup();
    await reply({ text: "PBFT 能容忍三分之一，见 [共识算法](chain/consensus.md#拜占庭容错)。" });
    const { streamId, conversationId = "" } = await service.ask({ question: "拜占庭容错", mode: "ask" });
    await finished(streamId);
    const draft = await service.article({ conversationId, title: "关于 PBFT" });
    expect(draft).toMatchObject({ title: "关于 PBFT", type: "article", private: true, answer: true, folder: "" });
    expect(draft.body).toContain("## 拜占庭容错");
    expect(draft.body).toContain("PBFT 能容忍三分之一，见 [共识算法](chain/consensus.md#拜占庭容错)。");
    expect(draft.body).not.toContain("出处");
    await service.deleteConversation(conversationId);
    expect(await service.conversations()).toEqual([]);
    await expect(service.conversation(conversationId)).rejects.toMatchObject({ code: "not_found" });
    await expect(service.conversation("../../etc")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("A-2 流的事件在 ask 返回之后才推：界面先拿到流 ID 再收事件", async () => {
    const { service, events, finished, reply } = await setup();
    await reply({ error: "boom" });
    const started = await service.ask({ question: "共识算法", mode: "ask" });
    expect(events.filter((event) => event.streamId === started.streamId)).toEqual([]);
    expect(await finished(started.streamId)).toMatchObject({ type: "error", code: "ai_error" });
  });
});

describe("划词菜单（A-4，docs/architecture.md 7.3 节）", () => {
  const quote = { text: "拜占庭容错", before: "前面是一段介绍。", after: "后面接着讲 PBFT。", title: "共识算法" };

  it("A-4 问 AI：选中的文字、文章标题、前后文和问题交给 AI（同样接着知识库）；接着当前对话", async () => {
    const { service, finished, reply, calls, notes } = await setup();
    await reply({ text: "它是一种容错能力。" });
    const first = await service.ask({ question: "goroutine 怎么调度", mode: "ask" });
    await finished(first.streamId);
    const started = await service.ask({ conversationId: first.conversationId, question: "这是什么意思", mode: "ask", quote, doc: { path: "chain/consensus.md", title: "共识算法" } });
    const turn = askResult(await finished(started.streamId)).turn;
    const call = (await calls())[1];
    expect(call?.prompt).toContain("用户在文章《共识算法》里选中了这段文字：\n<选中的文字>\n拜占庭容错\n</选中的文字>");
    expect(call?.prompt).toContain("<前文>\n前面是一段介绍。\n</前文>");
    expect(call?.prompt).toContain("<问题>\n这是什么意思\n</问题>");
    expect(call?.mcp).toEqual(await notes());
    expect(turn).toMatchObject({ question: "这是什么意思", quote: { text: "拜占庭容错", title: "共识算法" }, mode: "ask" });
    expect((await service.conversation(first.conversationId ?? "")).turns).toHaveLength(2);
  });

  it.each(AI_TOOLS)("MEM-06 %s 独立问答带只读 MCP，不再扫描或注入偏好",async tool=>{
    const {service,finished,reply,calls,notes}=await setup({tool});
    await reply({text:"好的"},{text:"已完成"});
    const first=await service.ask({mode:"ask",question:"我偏好用中文回答"});
    askResult(await finished(first.streamId));
    const next=await service.ask({mode:"ask",question:"能帮我写份总结吗"});
    askResult(await finished(next.streamId));
    expect(first.conversationId).not.toBe(next.conversationId);
    const prompts=await calls();
    expect(prompts[1].prompt).not.toContain("我偏好用中文回答");
    expect(prompts[1].mcp).toEqual(await notes());
  });

  it("A-4 AI 搜索：三个工具都联网、都接上只读的知识库；提示词要它先查知识库再上网查，没有问题", async () => {
    for (const tool of ["claude", "codex", "dsh"] as const) {
      const { service, finished, reply, calls, notes } = await setup({ tool });
      await reply({ text: "它是一种容错能力，你在 [共识算法](chain/consensus.md) 里记过。见 [维基百科](https://example.com/wiki/BFT)。" });
      const started = await service.ask({ question: "", mode: "search", quote });
      const result = askResult(await finished(started.streamId));
      const [call] = await calls();
      expect(call?.web, tool).toBe(true);
      expect(call?.mcp, tool).toEqual(await notes());
      expect(call?.prompt).toContain("先用 search_notes 查他的知识库里哪些地方提到了它");
      expect(call?.prompt).toContain("再上网搜索");
      expect(call?.prompt).not.toContain("<问题>");
      expect(result.turn).toMatchObject({ question: "", mode: "search", quote: { text: "拜占庭容错" }, sources: [], webSources: [] });
      expect((await service.conversation(result.conversationId)).title).toBe("AI 搜索：拜占庭容错");
      await expect(service.ask({ question: "", mode: "search" })).rejects.toMatchObject({ code: "bad_request" });
    }
  });

  it("A-4 翻译：汉字占一半以上译成英文，否则译成中文；流式推过去，完成时带译文、用量、工具；不接知识库", async () => {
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
    expect([toEnglish?.mcp, toChinese?.mcp]).toEqual([null, null]);
    // 翻译不进对话记录
    expect(await service.conversations()).toEqual([]);
  });
});

describe("整理建议（A-5，docs/architecture.md 7.3 节）", () => {
  it("A-5 只建议标题、目录；交给 AI 文章和目录列表（私有目录也在）；目录不是已有的就不给；没按格式回答报 ai_error；不接知识库", async () => {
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
    expect((await calls())[0]?.mcp).toBeNull();
    expect(prompt).toContain("- go — Go");
    expect(prompt).toContain("- chain — 区块链");
    expect(prompt).not.toContain("标签");
    await reply({ text: '{"title": "x", "section": "没有这个目录"}' });
    expect((await service.organize("chain/consensus.md")).section.suggested).toBeNull();
    await reply({ text: "我觉得挺好的。" });
    await expect(service.organize("chain/consensus.md")).rejects.toMatchObject({ code: "ai_error", message: "AI 没按格式回答，请重试" });
    await expect(service.organize("chain/_index.md")).rejects.toThrow("只有文章");
  });

  it("K-6 问答、AI 搜索、整理建议时从仓库现读知识库约定放进提示词，改了下一次就用上；翻译不放；没有约定时不写", async () => {
    const { service, reply, calls, finished, vault } = await setup();
    await reply({ match: "你帮用户整理", text: '{"title": "共识算法", "section": "chain"}' }, { text: "好的" });
    await writeFiles(vault, { [GUIDE_FILE]: "区块链的笔记放 chain/。" });
    await finished((await service.ask({ question: "这篇放哪？", mode: "ask" })).streamId);
    await writeFiles(vault, { [GUIDE_FILE]: "改过：区块链的笔记放 chain/ 下的子目录。" });
    await finished((await service.ask({ question: "", mode: "search", quote: { text: "PBFT", before: "", after: "", title: "共识算法" } })).streamId);
    await service.organize("chain/consensus.md");
    await finished((await service.translate("共识")).streamId);
    await fs.rm(path.join(vault, ".harness"), { recursive: true });
    await finished((await service.ask({ question: "再问", mode: "ask" })).streamId);
    const prompts = (await calls()).map((call) => call.prompt);
    expect(prompts[0]).toContain("<知识库约定>\n区块链的笔记放 chain/。\n</知识库约定>");
    expect(prompts[1]).toContain("<知识库约定>\n改过：区块链的笔记放 chain/ 下的子目录。\n</知识库约定>");
    expect(prompts[2]).toContain("<知识库约定>\n改过：");
    expect(prompts[3]).not.toContain("知识库约定");
    expect(prompts[4]).not.toContain("知识库约定");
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

  it("A-1 测试：发一句最短的话，显示能用（工具名、版本、模型）或失败的原因；不联网、不接知识库", async () => {
    const { service, reply, calls } = await setup();
    expect(await service.test("claude")).toEqual({ ok: true, message: "能用：Claude Code 1.0.0，模型 claude-opus-5-5" });
    expect((await calls())[0]?.prompt).toContain("只回复 OK");
    // 只有测试不联网（A-1）
    expect((await calls())[0]).toMatchObject({ web: false, mcp: null });
    expect(await service.test("codex")).toEqual({ ok: true, message: "能用：Codex 1.0.0（模型用它自己设置里的默认值）" });
    await reply({ error: "no API key", errorCode: "MISSING_CREDENTIAL" });
    const dsh = await service.test("dsh");
    expect(dsh.ok).toBe(false);
    expect(dsh.message).toMatch(/还没有配 DeepSeek 的 API key.*dsh web/);
    const missing = await setup({ toolPath: path.join(await tempDir("none"), "没有.cmd") });
    expect(await missing.service.test("claude")).toEqual({ ok: false, message: expect.stringContaining("没找到 Claude Code 的命令 claude") });
  });
});
