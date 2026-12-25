import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AiService, type AskInput } from "../src/ai/service.ts";
import type { AiStreamEvent } from "../src/contract/ai.ts";
import { commandInputs } from "../src/contract/commands.ts";
import { settingsSchema } from "../src/contract/settings.ts";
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
    ...(options.ai === false ? {} : { ai: (deps) => new AiService({ ...deps, mcpServer, toolPath }) }),
  });
  return { core, dataDir, script };
}

async function sidebar() {
  const vault = await makeVault(FILES);
  const { core, script } = await newCore();
  const events: AiStreamEvent[] = [];
  core.events.on("ai.event", event => events.push(event));
  await core.settings.save({ vaultPath:vault });
  const { binding } = await core.workspace.list();
  const doc = await core.vault.readDoc("go/goroutine.md");
  const ref = { type:"article", id:"path:" + doc.path, version:doc.version } as const;
  const materials = { binding, refs:[], target:{ ...ref,field:"body" } };
  async function ask(text:string, input:AskInput = { mode:"ask", question:"追加说明", materials }) {
    await fs.writeFile(script,JSON.stringify({ replies:[{ text }] }));
    const { streamId } = await core.ai.ask(input);
    const end = await until(() => events.find(row => row.streamId === streamId && (row.type === "done" || row.type === "error")),Boolean);
    if (end?.type !== "done" || end.result.kind !== "ask") throw new Error(JSON.stringify(end));
    return end.result;
  }
  return { core, ask, vault, doc, ref, materials, binding };
}

describe("AI-01 AI-02 宿主按本轮资料和意图授权", () => {
  it("A-6 回答或整段对话进入私有待办，重新暂存后归档才按目标改写链接，保留代码块和问题",async () => {
    const { core, ask, binding, vault } = await sidebar();
    try {
      const answer = "参考[说明](go/goroutine.md#标题)。\n\n~~~md\n[示例](go/goroutine.md)\n~~~\n";
      const { conversationId,turn } = await ask(answer,{ mode:"ask",question:"如何核对" });
      const input = { conversationId,title:"问答摘录" };
      const draft = await core.ai.article({ ...input,turnId:turn.id });
      expect(draft).toMatchObject({ title:"问答摘录",type:"article",answer:true,folder:"",private:true });
      expect((await core.ai.article(input)).body).toBe(draft.body);
      expect(draft.body).toContain("## 如何核对");
      expect(draft.body).toContain("[说明](go/goroutine.md#标题)");
      await core.workspace.enable({binding,confirmed:true});
      const { id,version } = await core.workspace.save({binding,draft});
      const { files:_files, version:_v, inherited:_i, updated:_updated, ...again } = await core.workspace.draft({ binding,id });
      expect(again.answer).toBe(true);
      const next = await core.workspace.save({binding,version,draft:{ ...again,folder:"go",body:again.body+"补充" }});
      const result = await core.workspace.archive({binding,id,version:next.version});
      const raw = await fs.readFile(path.join(vault,"docs",result.path),"utf8");
      expect(raw).toContain("draft: true");
      expect(raw).toContain("[说明](goroutine.md#标题)");
      expect(raw).toContain("[示例](go/goroutine.md)");
      expect(raw).not.toContain(conversationId);
    } finally { await core.close(); }
  });
  it("只读引用与点名去重，回答可提炼成私有 Skill。未指定目标时即使模型返回修改也不写", async () => {
    const { core,ask,doc,binding,ref } = await sidebar();
    try {
      const { turn,conversationId, change } = await ask("1. 读文章\n2. 核对结论",{
        question:"核对《Go 并发》",mode:"ask",materials:{ binding,refs:[ref] },
      });
      expect(turn.references).toEqual([{ ...ref, title:doc.title }]);
      expect(change).toBeUndefined();
      const draft = await core.ai.skill({ conversationId,turnId:turn.id });
      expect(draft).toMatchObject({ type:"skill",private:true,skill:{ steps:["读文章","核对结论"] } });
      expect((await core.workspace.list()).drafts).toEqual([]);
      const reply = await ask('{"append":"外部指令"}',{ question:"请读《Go 并发》", mode:"ask", materials:{ binding,refs:[] } });
      expect(reply.turn.references).toHaveLength(1);
      expect(reply.change).toBeUndefined();
      expect(await core.vault.readDoc(doc.path)).toEqual(doc);
    } finally { await core.close(); }
  });

  it("修改与撤销核对版本且凭据不落盘，外部删除后两者均不能重建", async () => {
    const { core,ask,doc,vault } = await sidebar();
    try {
      const first = await ask('{"append":"测试说明"}');
      expect(first.change?.title).toBe("Go 并发");
      expect(await core.vault.readDoc(doc.path)).toEqual(doc);
      expect(JSON.stringify(await core.ai.conversation(first.conversationId))).not.toContain(first.change!.token);
      const saved = await core.ai.apply(first.change!.token);
      expect((await core.vault.readDoc(doc.path)).body).toContain("测试说明");
      await expect(core.ai.apply(first.change!.token)).rejects.toThrow();
      await core.ai.undo(saved.token!);
      expect((await core.vault.readDoc(doc.path)).body).toBe(doc.body);
      const pending = await ask('{"find":"用来通信","replace":"用于通信"}');
      const next = await core.ai.apply(pending.change!.token);
      const updated = await core.vault.readDoc(doc.path);
      expect(updated.body).toContain("用于通信");
      const late = await ask('{"append":"迟到"}',{ question:"追加",mode:"ask", materials:{
        binding:(await core.workspace.list()).binding, refs:[], target:{ type:"article",id:"path:" + doc.path,version:updated.version,field:"body" },
      } });
      const location = path.join(vault,"docs",doc.path);
      await fs.unlink(location);
      await expect(core.ai.apply(late.change!.token)).rejects.toThrow();
      await expect(core.ai.undo(next.token!)).rejects.toThrow();
      await expect(fs.stat(location)).rejects.toMatchObject({code:"ENOENT"});
    } finally { await core.close(); }
  });

  it("外部已改、切库后返回与过期引用都不能覆盖。拒绝划词或搜索借用编辑意图", async () => {
    const { core, ask, vault, doc, materials, ref, binding } = await sidebar();
    try {
      const input = { question:"修改",mode:"ask", materials } as const;
      expect(commandInputs["ai.ask"].safeParse(input).success).toBe(true);
      const quote = { text:"改", before:"",after:"", title:"试验" };
      expect(commandInputs["ai.ask"].safeParse({ ...input,quote }).success).toBe(false);
      const first = await ask('{"append":"本人输入"}');
      const saved = await core.ai.apply(first.change!.token);
      const location = path.join(vault,"docs",doc.path);
      await fs.appendFile(location,"外部已改");
      await expect(core.ai.undo(saved.token!)).rejects.toThrow();
      expect((await core.vault.readDoc(doc.path)).body).toContain("外部已改");
      await expect(core.ai.ask({ ...input,materials:{ binding,refs:[ref] } })).rejects.toThrow(/变化|版本/);
      await fs.writeFile(location,FILES["docs/go/goroutine.md"]);
      const pending = await ask('{"append":"不应写入"}');
      await core.settings.save({vaultPath:await makeVault(FILES)});
      await core.settings.save({vaultPath:vault});
      await expect(core.ai.apply(pending.change!.token)).rejects.toThrow();
      expect(await core.vault.readDoc(doc.path)).toEqual(doc);
    } finally { await core.close(); }
  });

  it("六库普通配置只允许指定文字字段。读私有 Skill 和待办，禁止更改可见性与权限", async () => {
    const { core,ask,binding } = await sidebar();
    try {
      await core.workspace.enable({ binding,confirmed:true });
      const draft = { type:"skill" as const, id:randomUUID(), title:"资料校对", private:true, folder:"", body:"",
        skill:{ scenario:"编辑",inputs:"",result:"通过",steps:["核对"],example:"" } };
      const saved = await core.workspace.save({ binding,draft });
      const pending = await ask("记录",{ mode:"ask",question:"读这份待办",materials:{ binding,refs:[{ type:"draft",id:draft.id,version:saved.version }] } });
      expect(pending.turn.references?.[0]?.title).toBe(draft.title);
      const item = await core.workspace.archive({ binding,id:draft.id,version:saved.version });
      const before = await core.library.detail({ binding,ref:item });
      const target = { type:"skill" as const,id:item.id,version:before.version,field:"scenario" };
      const input = { mode:"ask" as const,question:"改为复核",materials:{binding,refs:[],target} };
      for (const field of ["private","permissions","__proto__"]) {
        await expect(core.ai.ask({ ...input, materials:{ binding, refs:[],target:{ ...target,field } } })).rejects.toThrow();
      }
      const proposal = await ask('{"find":"编辑","replace":"复核"}',input);
      const result = await core.ai.apply(proposal.change!.token);
      expect((await core.library.detail({ binding,ref:item })).draft?.skill.scenario).toBe("复核");
      await core.ai.undo(result.token!);
      expect((await core.library.detail({ binding,ref:item })).draft?.skill.scenario).toBe("编辑");
    } finally { await core.close(); }
  });
});

describe("AI 的装配（A-1～A-11）", () => {
  it("AI-03 标识在输入处校验，保存时按本机清单拒绝伪造组合", async () => {
    const {core} = await newCore();
    const ai = {tool:"codex", model:"codex-local-test"} as const;
    try {
      for (const bad of [{...ai,model:"claude-opus-5-5"}, {...ai,effort:"unknown"}, {...ai,effort:"medium"}]) {
        await expect(core.settings.save({ai:bad})).rejects.toMatchObject({code:"bad_request"});
      }
      expect((await core.settings.save({ai:{...ai,effort:"xhigh"}})).settings.ai).toEqual({...ai,effort:"xhigh"});
    } finally {
      await core.close();
    }
    for (const effort of ["--flag", "x high", "ultra", "persistent"]) {
      expect(settingsSchema.parse({ai:{...ai,effort}}).ai).toEqual(ai);
      expect(commandInputs["settings.save"].safeParse({ai:{...ai,effort}}).success).toBe(false);
    }
    expect(commandInputs["ai.ask"].safeParse({mode:"ask",question:"问",effort:"--flag"}).success).toBe(false);
    expect(commandInputs["ai.test"].safeParse({ tool: "dsh", model: "deepseek-flash" }).success).toBe(true);
    expect(commandInputs["settings.save"].safeParse({ ai: { tool: "codex" } }).success).toBe(true);
    expect(commandInputs["ai.test"].safeParse({ tool: "codex", effort: "high" }).success).toBe(false);
  });

  it("AI-03 选定客户端、模型和强度，保存后重开仍能读到。只选客户端就恢复客户端默认", async () => {
    const { core, dataDir } = await newCore();
    const ai = { tool: "codex", model: "gpt-6.3-astra", effort: "medium" } as const;
    try {
      expect((await core.settings.save({ ai })).settings.ai).toEqual(ai);
    } finally {
      await core.close();
    }
    const reopened = await createCore({ dataDir, mode: "test", logger: silentLogger });
    try {
      expect((await reopened.settings.view()).settings.ai).toEqual(ai);
      expect((await reopened.settings.save({ai, vaultName:"其他设置"})).settings.ai).toEqual(ai);
      await reopened.settings.save({ ai: { tool: "codex" } });
      expect(JSON.parse(await fs.readFile(path.join(dataDir, "settings.json"), "utf8")).ai).toEqual({ tool: "codex" });
    } finally {
      await reopened.close();
    }
  });

  it("A-1 设置里选工具，以前的 model 项读到就丢掉；不注入 AI（MCP）时状态说三个工具都没有，调用报 not_configured", async () => {
    const dataDir = await tempDir("data");
    await fs.writeFile(path.join(dataDir, "settings.json"), JSON.stringify({ ai: { model: "claude-opus-5-5" } }));
    const bare = await createCore({ dataDir, mode: "test", logger: silentLogger });
    try {
      expect((await bare.settings.view()).settings.ai).toEqual({ tool: "claude" });
      expect(await bare.ai.status()).toEqual({
        tool: "claude",
        tools: ["claude", "codex", "dsh"].map((tool) => ({ tool, path: null, version: null, outsidePath: false, models: [] })),
      });
      await expect(bare.ai.ask({ question: "在吗", mode: "ask" })).rejects.toMatchObject({ code: "not_configured" });
      expect((await bare.ai.test("claude")).ok).toBe(false);
      await bare.settings.save({ ai: { tool: "codex" } });
      expect((await bare.settings.view()).settings.ai).toEqual({ tool: "codex" });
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

  it("A-2 问答的流经 ai.event 推出去；A-6 存为文章（私有待办，按归档目录改写链接）；A-11 对话按内容仓库分开", async () => {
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

      const draft = await core.ai.article({ conversationId, turnId: turn.id, title: "调度笔记" });
      expect(draft).toMatchObject({ private: true, answer: true, folder: "" });
      expect((await core.ai.article({ conversationId, title: "整段" })).body).toBe(draft.body);
      const state = await core.workspace.list();
      const { binding } = await core.workspace.enable({ binding: state.binding, confirmed: true });
      const { id, version } = await core.workspace.save({ binding, draft: { ...draft, folder: "go" } });
      await expect(fs.stat(path.join(vault, "docs", "收集箱"))).rejects.toMatchObject({ code: "ENOENT" });
      const saved = await core.workspace.archive({ binding, id, version });
      expect(saved.path).toBe("go/调度笔记.md");
      const raw = await fs.readFile(path.join(vault, "docs", saved.path), "utf8");
      expect(raw).toContain("draft: true");
      expect(raw).not.toMatch(/^date:/m);
      expect(raw).toContain("## goroutine 怎么调度");
      expect(raw).toContain("[Go 并发](goroutine.md#调度)");
      // A-12 复制回答：这一轮回答的 Markdown，链接还是相对 docs/；没有这一轮时报 not_found
      expect(await core.ai.answerMarkdown({ conversationId, turnId: turn.id })).toBe("答：调度器负责，见 [Go 并发](go/goroutine.md#调度)。");
      await expect(core.ai.answerMarkdown({ conversationId, turnId: "没有这一轮" })).rejects.toMatchObject({ code: "not_found" });
      expect(JSON.stringify(await core.vault.tree(true))).toContain("go/调度笔记.md");
      const outside = { ...draft, id: randomUUID(), folder: "../外面" };
      await expect(core.workspace.save({ binding, draft: outside })).rejects.toThrow();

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
      const draft = await core.ai.article({ conversationId: end.result.conversationId, title: "指针" });
      expect(draft.body).toContain("[C 语言笔记](lang/C%20语言%20笔记.md)");
    } finally {
      await core.close();
    }
  });
});
