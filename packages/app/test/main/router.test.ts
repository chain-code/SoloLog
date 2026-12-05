import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError, createCore, silentLogger } from "@sololog/core";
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
  const core = await createCore({ dataDir, mode: "test", logger: silentLogger, legacyFile: path.join(dataDir, "none"), ai: (deps) => new AiService({ ...deps, mcpServer: { command: "SoloLog.exe", args: ["sololog-mcp.mjs"], env: {} }, toolPath: path.join(dataDir, "没有这个工具.cmd") }) });
  const fullPlatform: Platform = {
    events: new EventEmitter(),
    appInfo: () => ({ version: "0.2.0", platform: "win32", dataDir, isDev: true }),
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
  it("命令调到 core 和平台能力", async () => {
    const api = await caller();
    expect(await api.app.info()).toMatchObject({ version: "0.2.0" });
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
      "参数不对：vaultName：知识库名称不能为空",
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

  it("A-1、A-2、A-4、A-12 AI 的命令：参数不对报 bad_request；选的工具跟着设置走，以前的模型这类项不认", async () => {
    const api = await caller();
    expect(await api.ai.status()).toEqual({
      tool: "claude",
      tools: ["claude", "codex", "dsh"].map((tool) => ({ tool, path: null, version: null, outsidePath: false })),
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
    // 目录由 core 检查（不能跑到 docs 外面）
    expect(describeError(await failure(api.ai.saveAsDoc({ conversationId: "c", title: "t", section: "../外面" })))).toMatchObject({
      appCode: "bad_request",
    });
    expect((await api.settings.save({ ai: { tool: "dsh" } })).settings.ai).toEqual({ tool: "dsh" });
    expect((await api.ai.status()).tool).toBe("dsh");
    // 去掉的设置项（模型、向量、A-9、备份目录）不认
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
