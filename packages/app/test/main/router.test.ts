import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError, createCore, silentLogger } from "@sololog/core";
import { commandInputs } from "@sololog/core/contract";
import { AiService } from "@sololog/core/ai";
import { TRPCError } from "@trpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appRouter, describeError, isUnexpected, type Platform } from "../../src/main/router.ts";

const dirs: string[] = [];

afterEach(() => {
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

async function caller(platform: Partial<Platform> = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), "sololog-router-"));
  dirs.push(dataDir);
  const core = await createCore({ dataDir, mode: "test", logger: silentLogger, ai: (deps) => new AiService({ ...deps, mcpServer: { command: "SoloLog.exe", args: ["sololog-mcp.mjs"], env: {} }, toolPath: path.join(dataDir, "没有这个工具.cmd") }) });
  const fullPlatform: Platform = {
    events: new EventEmitter(),
    platform: "win32",
    pickFolder: async () => null,
    openExternal: async () => undefined,
    popupMenu: async () => null,
    mcpLaunch: () => ({ command: "C:\\Program Files\\SoloLog\\SoloLog.exe", script: "C:\\x\\sololog-mcp.mjs", available: true }),
    ...platform,
  };
  return appRouter.createCaller({ core, platform: fullPlatform });
}

async function failure(promise: Promise<unknown>): Promise<TRPCError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof TRPCError) {
      return error;
    }
    throw error;
  }
  throw new Error("应该失败却成功了");
}

describe("命令（docs/architecture.md 4.1、4.2 节）", () => {
  it("MEM-08 远端模型仅接受无凭据的 HTTPS 地址和明确确认",async()=>{
    const {memory}=await caller();
    const instance="a".repeat(64);
    for(const url of ["http://remote.test","https://x:y@example.test","https://example.test?key=unsafe","file:///tmp"]){
      expect((await failure(memory.models({instance,url}))).code).toBe("BAD_REQUEST");
    }
    const forged={instance,ticket:"12345678-1234-4123-b123-123456789012",confirmed:false};
    expect((await failure(memory.applyModel(forged as Parameters<typeof memory.applyModel>[0]))).code).toBe("BAD_REQUEST");
  });
  it("WS-07 目录创建限定本库类型、合法名称和当前绑定", async () => {
    const { library } = await caller();
    const binding = "a0f7b58c-700c-447c-816b-5cae8ae20282";
    const input = { binding, type:"tool" as const, parent:"", name:"设计" };
    for (const invalid of [{type:"article"}, {name:" "}, {name:"长".repeat(256)}, {root:"/tmp"}]) {
      const forged = { ...input,...invalid } as typeof input;
      expect((await failure(library.createFolder(forged))).code).toBe("BAD_REQUEST");
    }
    expect(describeError(await failure(library.folders({binding}))).appCode).toBe("not_configured");
    expect(describeError(await failure(library.createFolder(input))).appCode).toBe("not_configured");
  });
  it("WS-03 IN-02 新入口拒绝伪造确认、指定根路径和无版本归档", async () => {
    const { workspace } = await caller();
    const binding = "a0f7b58c-700c-447c-816b-5cae8ae20282";
    for (const input of [{ binding, confirmed: false }, { binding, confirmed: true, root: "/tmp" }]) {
      const forged = input as Parameters<typeof workspace.enable>[0];
      expect((await failure(workspace.enable(forged))).code).toBe("BAD_REQUEST");
    }
    expect((await failure(workspace.archive({ binding, id: binding, version: "" }))).code).toBe("BAD_REQUEST");
    expect(describeError(await failure(workspace.list())).appCode).toBe("not_configured");
  });
  it("命令调到 core 和平台能力", async () => {
    const api = await caller();
    const mcp = await api.settings.mcpCommand();
    expect(mcp.available).toBe(true);
    expect(JSON.parse(mcp.json)).toEqual({
      mcpServers: {
        sololog: { command: "C:\\Program Files\\SoloLog\\SoloLog.exe", args: ["C:\\x\\sololog-mcp.mjs"], env: { ELECTRON_RUN_AS_NODE: "1" } },
      },
    });
    expect(await api.settings.pickFolder({ title: "选择" })).toBeNull();
    expect((await api.settings.get()).vault.ok).toBe(false);
  });

  it("X-4 参数不对时报 bad_request，报错是中文", async () => {
    const api = await caller();
    const error = await failure(api.doc.read({ path: 42 as unknown as string }));
    expect(error.code).toBe("BAD_REQUEST");
    const view = describeError(error);
    expect(view.appCode).toBe("bad_request");
    expect(view.message).toMatch(/^参数不对：path：/);
    expect(view.message).toMatch(/[\u4e00-\u9fa5]/);
    expect(describeError(await failure(api.settings.save({ vaultName: "  " }))).message).toBe(
      "参数不对：vaultName：文库名称不能为空",
    );
    const extra = { title: "x", extra: 1 } as unknown as { title: string };
    expect((await failure(api.settings.pickFolder(extra))).code).toBe("BAD_REQUEST");
  });

  it("业务错误原样带回 code 和 details，不算意外", async () => {
    const api = await caller();
    const error = await failure(api.doc.read({ path: "a.md" }));
    expect(describeError(error)).toMatchObject({ appCode: "not_configured", details: { setting: "vaultPath" } });
    expect(isUnexpected(error)).toBe(false);
  });

  it("CFG-01 CFG-03 伪造地址和多余参数在检查、克隆和保存时拒绝", async () => {
    const { settings } = await caller();
    const input = { vaultPath: "", vaultUrl: "https://token@example.invalid/project" };
    for (const request of [settings.checkVault(input), settings.clone(input), settings.save(input)]) {
      const error = describeError(await failure(request));
      expect(error.appCode).toBe("bad_request");
      expect(error.message).not.toContain("token");
    }
    const forged = { ...input, vaultUrl: "", deployRepoPath: "", deployRepoUrl: "", hugoProjectPath: "", buildCommand: "hugo", themePath: "other" };
    expect((await failure(settings.checkSite(forged))).code).toBe("BAD_REQUEST");
  });

  it("R-5 外链只接受 http、https、mailto", async () => {
    const openExternal = vi.fn(async () => undefined);
    const api = await caller({ openExternal });
    await api.shell.openExternal({ url: "https://example.com/" });
    expect(openExternal).toHaveBeenCalledWith("https://example.com/");
    const error = await failure(api.shell.openExternal({ url: "file:///C:/Windows/system32/calc.exe" }));
    expect(describeError(error)).toEqual({ message: "链接地址无效，无法打开", appCode: "bad_request" });
    expect(openExternal).toHaveBeenCalledTimes(1);
  });

  it("U-2 在系统菜单里点的命令推给界面；取消订阅后不再收", async () => {
    const events = new EventEmitter();
    const api = await caller({ events });
    const commands = (await api.app.onCommand())[Symbol.asyncIterator]();
    const first = commands.next();
    await vi.waitFor(() => expect(events.listenerCount("command")).toBe(1));
    events.emit("command", "app.settings");
    expect(await first).toEqual({ value: "app.settings", done: false });
    await commands.return?.();
    expect(events.listenerCount("command")).toBe(0);
  });

  it("其他异常报 internal，要记日志", async () => {
    const api = await caller({
      pickFolder: async () => {
        throw new Error("对话框打不开");
      },
    });
    const error = await failure(api.settings.pickFolder({ title: "选择" }));
    expect(describeError(error)).toEqual({ message: "内部错误：对话框打不开", appCode: "internal" });
    expect(isUnexpected(error)).toBe(true);
  });

  it("UP-01 上传风险确认只接受布尔值", async () => {
    const api = await caller();
    const review = { token:"a".repeat(64), access:"private" as const, confirmedWarnings:"yes" as unknown as boolean };
    expect((await failure(api.jobs.start({kind:"upload",review}))).code).toBe("BAD_REQUEST");
  });

  it("J-2 任务占用仓库时报 busy，details 带上占用的任务，界面可以直接打开它", async () => {
    const api = await caller();
    const vault = mkdtempSync(path.join(os.tmpdir(), "sololog-router-vault-"));
    dirs.push(vault);
    mkdirSync(path.join(vault, "docs"));
    writeFileSync(path.join(vault, "_index.md"), "---\ntitle: 首页\n---\n");
    await api.settings.save({ vaultPath: vault });
    const upload = await api.jobs.start({ kind: "upload" });
    expect(upload).toMatchObject({ kind: "upload", status: "running" });
    const busy = await failure(api.jobs.start({ kind: "upload" }));
    expect(describeError(busy)).toEqual({
      message: "上传任务正在执行",
      appCode: "busy",
      details: { jobId: upload.id, kind: "upload" },
    });
    expect((await api.jobs.last()).map((job) => job.id)).toContain(upload.id);
    expect((await api.jobs.get({ id: upload.id })).logs.length).toBeGreaterThan(0);
    for (const kind of ["deploy", "backup", "embed"]) {
      expect((await failure(api.jobs.start({ kind } as unknown as { kind: "upload" }))).code).toBe("BAD_REQUEST");
    }
  });

  it("E-10、C-3、X-5 图床的命令：参数不对报 bad_request；密钥只进不出；没配时报 not_configured；以前插图片的设置不认", async () => {
    const api = await caller();
    const imageHost = { provider: "aliyun-oss" as const, accessKeyId: " LTAI ", bucket: "b", region: "oss-cn-hangzhou", path: "img", domain: "" };
    expect((await api.settings.save({ imageHost })).settings.imageHost).toEqual({ ...imageHost, accessKeyId: "LTAI" });
    for (const bad of [{ ...imageHost, provider: "qiniu" }, { ...imageHost, accessKeySecret: "x" }]) {
      expect((await failure(api.settings.save({ imageHost: bad } as unknown as { imageHost: typeof imageHost }))).code).toBe("BAD_REQUEST");
    }
    const removed = { image: { policy: "repo", dir: "assets", uploadCommand: "" } } as unknown as { vaultName: string };
    expect((await failure(api.settings.save(removed))).code).toBe("BAD_REQUEST");

    expect(describeError(await failure(api.secrets.set({ value: "  " }))).message).toBe("参数不对：value：密钥不能为空");
    // 这里没有系统加密：存不了，说明原因；状态里只有填没填
    expect(await api.secrets.status()).toEqual({ filled: false, unavailable: expect.any(String) });
    expect(describeError(await failure(api.secrets.set({ value: "secret" })))).toMatchObject({ appCode: "not_configured" });
    expect(await api.secrets.clear()).toBeNull();

    expect(describeError(await failure(api.image.upload({ bytes: [1] as unknown as Uint8Array<ArrayBuffer>, type: "image/png" }))).appCode).toBe("bad_request");
    const huge = new Uint8Array(20 * 1024 * 1024 + 1);
    expect(describeError(await failure(api.image.upload({ bytes: huge, type: "image/png" }))).message).toBe("参数不对：bytes：图片不能超过 20MB");
    expect(describeError(await failure(api.image.upload({ bytes: new Uint8Array([1]), type: "image/png" })))).toMatchObject({ appCode: "not_configured" });
    expect(await api.image.test({ config: imageHost })).toEqual({ ok: false, message: expect.any(String) });
    expect((await failure(api.image.test({ config: { ...imageHost, accessKeySecret: "x" } } as unknown as { config: typeof imageHost }))).code).toBe("BAD_REQUEST");
  });

  it("AI-03 模型与强度须匹配客户端，问答只允许临时选强度", async () => {
    const api = await caller();
    const ai = { tool: "claude", model: "claude-opus-5-5", effort: "low" } as const;
    expect(describeError(await failure(api.settings.save({ ai }))).appCode).toBe("bad_request");
    expect((await api.ai.test(ai)).ok).toBe(false);
    for (const bad of [{...ai,model:"--flag"},{tool:"codex",model:"sample",effort:"persistent"}, { tool: "claude", effort: "low" }] as const) {
      expect((await failure(api.settings.save({ ai: bad }))).code).toBe("BAD_REQUEST");
      expect((await failure(api.ai.test(bad))).code).toBe("BAD_REQUEST");
    }
    const ask = { question: "问", mode: "ask", effort: "high" } as const;
    expect(describeError(await failure(api.ai.ask({question:"问",mode:"ask"}))).appCode).toBe("command_not_found");
    const changeModel = { ...ask, model: "gpt-6.3-astra" };
    expect((await failure(api.ai.ask(changeModel))).code).toBe("BAD_REQUEST");
    await api.settings.save({ ai: { tool: "dsh" } });
    expect(describeError(await failure(api.ai.ask(ask))).appCode).toBe("bad_request");
  });

  it("A-1、A-2、A-4、A-12 AI 的命令：参数不对报 bad_request，选的工具跟着设置走", async () => {
    const api = await caller();
    expect(await api.ai.status()).toEqual({
      tool: "claude",
      tools: ["claude", "codex", "dsh"].map((tool) => ({ tool, path: null, version: null, outsidePath: false, models: [] })),
    });
    expect(describeError(await failure(api.ai.ask({ question: "  ", mode: "ask" }))).message).toBe("参数不对：question：问题不能为空");
    expect(describeError(await failure(api.ai.ask({ question: "", mode: "search" }))).message).toBe("参数不对：quote：AI 搜索要先选中文字");
    expect(describeError(await failure(api.ai.translate({ text: "  " }))).message).toBe("参数不对：text：要翻译的文字不能为空");
    for (const tool of ["gemini", "anthropic"]) {
      expect((await failure(api.ai.test({ tool } as unknown as { tool: "claude" }))).code).toBe("BAD_REQUEST");
    }
    // 选的工具没找到：说是哪个工具
    // 去掉的范围、正文这类参数不认
    const old = { question: "在吗", mode: "ask", scope: "doc", docPath: "a.md", docText: "x" } as unknown as { question: string; mode: "ask" };
    expect((await failure(api.ai.ask(old))).code).toBe("BAD_REQUEST");
    expect(describeError(await failure(api.ai.ask({ question: "在吗", mode: "ask", doc: { path: "a.md", title: "甲" } })))).toMatchObject({
      appCode: "command_not_found",
      details: { command: "claude" },
    });
    expect(await api.ai.test({ tool: "codex" })).toEqual({ ok: false, message: expect.stringContaining("没找到 Codex 的命令 codex") });
    expect((await failure(api.ai.conversation({ id: "x".repeat(41) }))).code).toBe("BAD_REQUEST");
    expect((await failure(api.ai.answerMarkdown({ conversationId: "c", turnId: "x".repeat(41) }))).code).toBe("BAD_REQUEST");
    expect((await api.settings.save({ ai: { tool: "dsh" } })).settings.ai).toEqual({ tool: "dsh" });
    expect((await api.ai.status()).tool).toBe("dsh");
    // 去掉的设置项（向量、A-9、备份目录）不认
    const removed = { ai: { tool: "claude", model: "claude-opus-5-5", embedModel: "voyage-4-large" } } as unknown as { ai: { tool: "claude" } };
    expect((await failure(api.settings.save(removed))).code).toBe("BAD_REQUEST");
    expect((await failure(api.settings.save({ ai: { tool: "gemini" } } as unknown as { ai: { tool: "claude" } }))).code).toBe("BAD_REQUEST");
    expect((await failure(api.settings.save({ backupRootPath: "/x" } as unknown as { vaultName: string }))).code).toBe("BAD_REQUEST");
    // 停一个不存在的流：什么都不做
    await api.ai.stop({ streamId: "nope" });
  });

  it("X-3 来源不明的请求报 bad_request", () => {
    const view = describeError(new TRPCError({ code: "FORBIDDEN", message: "Forbidden" }));
    expect(view).toEqual({ message: "拒绝来源不明的请求", appCode: "bad_request" });
    expect(describeError(new TRPCError({ code: "INTERNAL_SERVER_ERROR", cause: new AppError("busy", "忙") })).appCode).toBe(
      "busy",
    );
  });
});

it("桌面只开放带影响预览的目录回收、统一资料操作和助手待办入口", () => {
  const procedures = Object.keys(appRouter._def.procedures);
  for (const key of ["section.trash", "section.stats", "workspace.skill", "workspace.file", "workspace.visibility", "ai.saveAsDoc", "app.info", "vault.status"]) {
    expect(procedures).not.toContain(key);
    expect(Object.keys(commandInputs)).not.toContain(key);
  }
  expect(commandInputs["settings.save"].safeParse({ inboxDir: "其他" }).success).toBe(false);
  expect(commandInputs["library.imports"].safeParse({ binding: crypto.randomUUID(), path: "普通文章.md" }).success).toBe(false);
  for (const path of ["", "  "]) {
    expect(commandInputs["ai.ask"].safeParse({ question: "提问", mode: "ask", doc: { path, title: "资料" } }).success).toBe(false);
    expect(commandInputs["doc.read"].safeParse({ path }).success).toBe(false);
    expect(commandInputs["doc.save"].safeParse({ path, version: "v", body: "正文" }).success).toBe(false);
  }
});
