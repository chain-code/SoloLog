import path from "node:path";
import { createCore, errorMessage, resolveDataDir, WorkerIndex, withExtraPaths } from "@sololog/core";
import { AiService } from "@sololog/core/ai";
import { app, type BrowserWindow, dialog } from "electron";
import fixPath from "fix-path";
import createIndexWorker from "./indexWorker.ts?nodeWorker";
import { registerIpc } from "./ipc.ts";
import { createLogger } from "./log.ts";
import { installMenu } from "./menu.ts";
import { createPlatform, secretCipher, trashItem } from "./platform.ts";
import { handleAppProtocol, redirectDevVaultRequests, registerAppScheme } from "./protocol.ts";
import { appRouter } from "./router.ts";
import { APP_ENTRY, isTrustedUrl } from "./trust.ts";
import { createMainWindow, restrictPermissions } from "./window.ts";

/** 开发模式（npm run dev）或直接用 electron 运行构建产物（端到端测试）时为真 */
const isDev = !app.isPackaged;
/** 退出前收尾最多等多久（任务里写 .git/index 的步骤要等它跑完） */
const QUIT_DEADLINE_MS = 30_000;
/** electron-vite dev 设置的界面开发服务器地址；安装版不认它，免得环境变量把窗口指到别处（第 9 节） */
const devRendererUrl = isDev ? process.env.ELECTRON_RENDERER_URL : undefined;
/**
 * Anthropic 的地址（docs/architecture.md 7.1、第 9 节）：官方地址。只有开发、端到端测试（没打包）认项目自己的
 * SOLOLOG_ANTHROPIC_BASE_URL，指到测试里起的本地假服务
 */
const anthropicBaseUrl = (isDev && process.env.SOLOLOG_ANTHROPIC_BASE_URL) || "https://api.anthropic.com";

// 不认 Anthropic SDK 自己的这几个环境变量（X-5、X-6），开发模式也一样：用 Claude Code 的人常在用户环境变量里把
// ANTHROPIC_BASE_URL 设成中转或代理，应用的密钥和知识库内容不能跟着发过去
for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_LOG"]) {
  delete process.env[name];
}

// 这几步都要在 app ready 之前做
registerAppScheme();
const dataDir = resolveDataDir({ dev: isDev });
app.setPath("userData", dataDir);
app.setPath("sessionData", path.join(dataDir, "chromium"));

let mainWindow: BrowserWindow | null = null;
/** 正在退出前的收尾（窗口已经关了，进程还在等任务停下） */
let closing = false;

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

  const core = await createCore({
    dataDir,
    mode: isDev ? "dev" : "app",
    logger,
    platform: { trash: trashItem },
    // 全文索引在 worker 线程里建、搜（docs/architecture.md 6.2 节）
    searchIndex: (onProgress) => new WorkerIndex(() => createIndexWorker({ workerData: { dataDir } }), onProgress),
    // 密钥用系统的加密（X-5，docs/architecture.md 7.6 节）：只有主进程能解开
    cipher: secretCipher,
    // 应用内的 AI（第 7 节）：只有应用注入，MCP 里没有；总是显式给地址
    ai: (deps) => new AiService({ ...deps, anthropicBaseUrl }),
  });
  // 退出前取消运行中的任务（结束它们拉起的命令）、停掉文件监听，收尾完了再退。
  // 拦下 will-quit 之后再调 app.quit() 不会再退出，所以收尾后用 app.exit()。收尾最多等 30 秒：写 .git/index 的步骤
  // （git add、commit、merge）要等它跑完，最多 20 秒后强行结束（docs/architecture.md 5.2 节）；平常一两秒就收完了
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
  // 开发模式不导入旧版设置：免得开发时指向真实的内容仓库（docs/architecture.md 2.3 节）
  if (!isDev && (await core.settings.importLegacyOnce())) {
    logger.info("已从旧版导入内容仓库的路径");
  }

  const isTrusted = (url: string | undefined) => isTrustedUrl(url, devRendererUrl);
  handleAppProtocol({ core, rendererRoot: path.join(import.meta.dirname, "../renderer"), logger });
  if (devRendererUrl) {
    redirectDevVaultRequests(devRendererUrl);
  }
  restrictPermissions();
  installMenu(isDev);
  const platform = createPlatform({ dataDir, isDev, getWindow: () => mainWindow });
  registerIpc({ router: appRouter, context: { core, platform }, isTrusted, logger });

  const openWindow = async () => {
    mainWindow = await createMainWindow({
      dataDir,
      isDev,
      url: devRendererUrl ?? APP_ENTRY,
      preload: path.join(import.meta.dirname, "../preload/index.cjs"),
    });
    mainWindow.on("closed", () => {
      mainWindow = null;
    });
  };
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
      dialog.showErrorBox("SoloLog 启动失败", errorMessage(error, "未知错误"));
      app.quit();
    });
}
