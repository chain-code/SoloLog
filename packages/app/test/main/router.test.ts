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
  const core = await createCore({ dataDir, mode: "test", logger: silentLogger, legacyFile: path.join(dataDir, "none"), ai: (deps) => new AiService(deps) });
  const fullPlatform: Platform = {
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
    expect(await api.settings.mcpCommand()).toMatchObject({
      command: "C:\\Program Files\\SoloLog\\SoloLog.exe",
      args: ["C:\\x\\sololog-mcp.mjs"],
      env: { ELECTRON_RUN_AS_NODE: "1" },
      available: true,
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
    // C-3：图片目录的名字里有空格、# % ( ) 这类字符时，插进正文的地址会失效
    const image = { policy: "repo" as const, uploadCommand: "" };
    for (const dir of ["my images", "C#", "图(1)", "100%"]) {
      expect(describeError(await failure(api.settings.save({ image: { ...image, dir } }))).message).toMatch(/^参数不对：image\.dir：图片目录的名字里不能有空格/);
    }
    expect((await api.settings.save({ image: { ...image, dir: "assets/截图" } })).settings.image.dir).toBe("assets/截图");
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
    await api.settings.save({ vaultPath: vault, backupRootPath: path.join(vault, "..", `${path.basename(vault)}-backups`) });
    dirs.push(path.join(vault, "..", `${path.basename(vault)}-backups`));
    const upload = await api.jobs.start({ kind: "upload" });
    expect(upload).toMatchObject({ kind: "upload", status: "running" });
    const busy = await failure(api.jobs.start({ kind: "backup" }));
    expect(describeError(busy)).toEqual({
      message: "上传任务正在执行",
      appCode: "busy",
      details: { jobId: upload.id, kind: "upload" },
    });
    expect((await api.jobs.list()).map((job) => job.id)).toContain(upload.id);
    expect((await api.jobs.get({ id: upload.id })).logs.length).toBeGreaterThan(0);
    const unknownKind = { kind: "deploy" } as unknown as { kind: "upload" };
    expect((await failure(api.jobs.start(unknownKind))).code).toBe("BAD_REQUEST");
  });

  it("A-1、A-2 AI 的命令：参数不对报 bad_request；没有系统加密时存不了密钥；语义搜索要先生成向量", async () => {
    const api = await caller();
    expect(await api.ai.status()).toMatchObject({ keys: { anthropic: false, voyage: false }, semanticReady: false, vectors: null });
    expect(describeError(await failure(api.secrets.set({ name: "anthropic", value: "sk-test" })))).toMatchObject({ appCode: "not_configured" });
    expect(describeError(await failure(api.secrets.set({ name: "anthropic", value: "   " }))).message).toBe("参数不对：value：密钥不能为空");
    const unknownSecret = { name: "openai" } as unknown as { name: "anthropic" };
    expect((await failure(api.secrets.clear(unknownSecret))).code).toBe("BAD_REQUEST");
    expect(describeError(await failure(api.ai.ask({ question: "  ", scope: "vault" }))).message).toBe("参数不对：question：问题不能为空");
    expect((await failure(api.ai.conversation({ id: "x".repeat(41) }))).code).toBe("BAD_REQUEST");
    // 目录由 core 检查（不能跑到 docs 外面）
    expect(describeError(await failure(api.ai.saveAsDoc({ conversationId: "c", title: "t", section: "../外面" })))).toMatchObject({
      appCode: "bad_request",
    });
    const ai = { model: "claude-opus-5-5", embedModel: "voyage-4-large", excludePrivate: false };
    expect(describeError(await failure(api.settings.save({ ai: { ...ai, embedBaseUrl: "ftp://example.com" } }))).message).toBe(
      "参数不对：ai.embedBaseUrl：接口地址要是 http:// 或 https:// 开头的网址",
    );
    expect((await api.settings.save({ ai: { ...ai, embedBaseUrl: "https://api.voyageai.com/v1/" } })).settings.ai.embedBaseUrl).toBe(
      "https://api.voyageai.com/v1",
    );
    expect(describeError(await failure(api.search.semantic({ q: "调度" })))).toMatchObject({ appCode: "not_configured" });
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
