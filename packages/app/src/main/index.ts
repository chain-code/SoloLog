import { EventEmitter } from "node:events";
import path from "node:path";
import { type Core, type Logger, createCore, errorMessage, resolveDataDir, WorkerIndex, withExtraPaths } from "@sololog/core";
import { AiService, installationProbe, projectModel } from "@sololog/core/ai";
import { ImageService } from "@sololog/core/images";
import { app, type BrowserWindow, dialog, shell } from "electron";
import { isAllowedExternalUrl } from "./externalUrl.ts";
import fixPath from "fix-path";
import createIndexWorker from "./indexWorker.ts?nodeWorker";
import { registerIpc } from "./ipc.ts";
import { createLogger } from "./log.ts";
import { installMenu } from "./menu.ts";
import { createPlatform, secretCipher, trashItem } from "./platform.ts";
import { handleAppProtocol, redirectDevVaultRequests, registerAppScheme } from "./protocol.ts";
import { appRouter, type Platform } from "./router.ts";
import { APP_ENTRY, isTrustedUrl } from "./trust.ts";
import { createMainWindow, forceLightAppearance, restrictPermissions } from "./window.ts";

/** 开发模式（npm run dev）或直接用 electron 运行构建产物（端到端测试）时为真 */
const isDev = !app.isPackaged;
const isE2E = isDev && process.env.SOLOLOG_E2E === "1";
/** 退出前收尾最多等多久（任务里写 .git/index 的步骤要等它跑完） */
const QUIT_DEADLINE_MS = 30_000;
/** electron-vite dev 设置的界面开发服务器地址；安装版不认它，免得环境变量把窗口指到别处（第 9 节） */
const devRendererUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
/**
 * 测试用的假 AI 工具（docs/architecture.md 7.1、第 9 节）：只有没打包时认 SOLOLOG_AI_TOOL_PATH，三个工具的命令都换成它
 * （端到端测试指到假脚本）；安装版不认，免得 AI 工具被指到别处
 */
const aiToolPath = (isDev && process.env.SOLOLOG_AI_TOOL_PATH) || undefined;
/**
 * 测试用的图床（docs/architecture.md 3.7、第 9 节）：只有没打包时认 SOLOLOG_OSS_ENDPOINT（请求都发到端到端测试里起的假 OSS 服务）、
 * SOLOLOG_PICGO_CONFIG（从 PicGo 导入时读的配置文件）；安装版不认，免得图床被指到别处
 */
const ossEndpoint = (isDev && process.env.SOLOLOG_OSS_ENDPOINT) || undefined;
const picgoFile = (isDev && process.env.SOLOLOG_PICGO_CONFIG) || undefined;

// 这几步都要在 app ready 之前做
if (isE2E && process.platform === "darwin") {
  app.setActivationPolicy("accessory");
}
registerAppScheme();
const dataDir = resolveDataDir({ dev: isDev });
app.setPath("userData", dataDir);
app.setPath("sessionData", path.join(dataDir, "chromium"));

let mainWindow: BrowserWindow | null = null;
/** 正在退出前的收尾（窗口已经关了，进程还在等任务停下） */
let closing = false;

async function desktopCore(logger: Logger, platform: Platform): Promise<Core> {
  const mcp = platform.mcpLaunch();
  if (!mcp.available) {
    logger.warn(`没有 MCP 服务的单文件，问答时 AI 查不了知识库（开发时先 npm run build:mcp）：${mcp.script}`);
  }
  const mcpServer = { command: mcp.command, args: [mcp.script], env: { ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: dataDir } };

  const core: Core = await createCore({
    githubEndpoint: isDev ? process.env.SOLOLOG_GITHUB_ENDPOINT : undefined,
    projectModel: projectModel(dataDir, () => core.ai.status()),
    installProbe: installationProbe(dataDir, aiToolPath),
    showOriginal: file => shell.showItemInFolder(file),
    openWebsite: async url => {
      if (!isAllowedExternalUrl(url) || !/^https?:\/\//i.test(url)) throw new Error("链接地址无效，无法打开");
      await platform.openExternal(url);
    },
    dataDir,
    mode: isDev ? "dev" : "app",
    themePath: isDev ? path.resolve(import.meta.dirname, "../../dist/site") : path.join(process.resourcesPath, "site"),
    logger,
    platform: { trash: trashItem },
    // 全文索引在 worker 线程里建、搜（docs/architecture.md 6.2 节）
    searchIndex: (onProgress) => new WorkerIndex(() => createIndexWorker({ workerData: { dataDir } }), onProgress),
    // 密钥用系统的加密（X-5，docs/architecture.md 3.7 节）：只有主进程能解开
    cipher: secretCipher,
    // 应用内的 AI（第 7 节）：只有应用注入，MCP 里没有
    ai: (deps) => new AiService({ ...deps, mcpServer, toolPath: aiToolPath }),
    // 图床（3.7 节）：同样只有应用注入
    images: (deps) => new ImageService({ ...deps, endpoint: ossEndpoint, picgoFile }),
  });
  return core;
}

function closeOnQuit(core: Core, logger: Logger): void {
  // 不打断 Git 索引写入。拦截 will-quit 后用 app.exit 结束，避免再次触发退出流程。
  app.on("will-quit", (event) => {
    if (closing) {
      return;
    }
    closing = true;
    event.preventDefault();
    const deadline = new Promise<void>((resolve) => setTimeout(resolve, QUIT_DEADLINE_MS));
    void Promise.race([core.close(), deadline])
      .catch((error: unknown) => logger.warn("退出前的收尾失败", error))
      .finally(() => app.exit(0));
  });
}

async function openWindow(): Promise<void> {
  mainWindow = await createMainWindow({
    dataDir,
    isDev,
    isE2E,
    url: devRendererUrl ?? APP_ENTRY,
    preload: path.join(import.meta.dirname, "../preload/index.cjs"),
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function start(): Promise<void> {
  const logger = createLogger(dataDir, { echo: isDev });
  logger.info(`启动 SoloLog ${app.getVersion()}（${isDev ? "开发模式" : "安装版"}），数据目录 ${dataDir}`);
  // P-7：macOS 上从访达、程序坞启动时 PATH 只有系统目录，先从登录 shell 取一次，再补上常见的位置兜底
  if (process.platform === "darwin") {
    try {
      fixPath();
    } catch (error) {
      logger.warn("从登录 shell 取 PATH 失败", error);
    }
    process.env.PATH = withExtraPaths(process.env.PATH);
  }

  const platform = createPlatform({ dataDir, events: new EventEmitter(), getWindow: () => mainWindow });
  const core = await desktopCore(logger, platform);
  closeOnQuit(core, logger);

  const isTrusted = (url: string | undefined) => isTrustedUrl(url, devRendererUrl);
  handleAppProtocol({ core, rendererRoot: path.join(import.meta.dirname, "../renderer"), logger });
  if (devRendererUrl) {
    redirectDevVaultRequests(devRendererUrl);
  }
  restrictPermissions();
  forceLightAppearance();
  installMenu(isDev, (id) => platform.events.emit("command", id));
  registerIpc({ router: appRouter, context: { core, platform }, isTrusted, logger });

  await openWindow();

  app.on("activate", () => {
    if (!mainWindow && !closing) {
      void openWindow();
    }
  });
}

// D-3：已经开着时再启动，只把已有的窗口带到前面
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (isE2E) return;
    // 收尾时窗口已经关了，新开的这个又因为单实例直接退出：说一声，免得点了没反应
    if (closing) {
      void dialog.showMessageBox({
        type: "info",
        title: "SoloLog",
        message: "SoloLog 正在退出",
        detail: "在等任务里正在写 git 的那一步做完（最多半分钟）。退出以后再打开。",
      });
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.focus();
    }
  });
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      const message = errorMessage(error, "未知错误");
      if (isE2E) console.error("SoloLog 启动失败", message);
      else dialog.showErrorBox("SoloLog 启动失败", message);
      app.quit();
    });
}
