import { app, BrowserWindow, type BrowserWindowConstructorOptions, nativeTheme, session, shell } from "electron";
import windowStateKeeper from "electron-window-state";
import { isAllowedExternalUrl } from "./externalUrl.ts";

export interface MainWindowOptions {
  dataDir: string;
  isDev: boolean;
  isE2E: boolean;
  url: string;
  preload: string;
}

/** D-2：第一次打开的大小、最小大小 */
const DEFAULT_SIZE = { width: 1440, height: 920 };
const MIN_SIZE = { width: 800, height: 560 };
/** 工具栏的高度（px），和界面 tokens.css 的 --toolbar-height 一致；窗口按钮按它对齐 */
const TOOLBAR_HEIGHT = 52;

/** 标题栏和工具栏合一（docs/architecture.md 1.7 节）；只有浅色，颜色固定，不跟随系统（U-1） */
function windowChrome(platform: NodeJS.Platform = process.platform): BrowserWindowConstructorOptions {
  if (platform === "darwin") {
    // 左边栏是系统的毛玻璃：不设 backgroundColor，设了页面就不透明了
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 20, y: 18 },
      vibrancy: "sidebar",
    };
  }
  return {
    titleBarStyle: "hidden",
    // Windows 的窗口按钮画在工具栏右端
    titleBarOverlay: { color: "#00000000", symbolColor: "#000000", height: TOOLBAR_HEIGHT },
    backgroundColor: "#ffffff",
  };
}

/** 界面只有浅色（U-1）：macOS 的毛玻璃、系统菜单也固定成浅色，不然系统是深色时左边栏是深的、字看不清 */
export function forceLightAppearance(): void {
  if (process.platform === "darwin") {
    nativeTheme.themeSource = "light";
  }
}

/** 权限请求只允许剪贴板写入（docs/architecture.md 第 9 节） */
export function restrictPermissions(): void {
  const allowed = new Set(["clipboard-sanitized-write"]);
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => allowed.has(permission));
}

/**
 * 主窗口（D-2）：大小、位置、是否最大化由 electron-window-state 记在 <数据目录>/window-state.json，
 * 记下的位置已经不在任何屏幕上时它会回到默认大小。拦截导航，外链交给系统浏览器（R-5、第 9 节）。
 */
export async function createMainWindow(options: MainWindowOptions): Promise<BrowserWindow> {
  const state = windowStateKeeper({
    defaultWidth: DEFAULT_SIZE.width,
    defaultHeight: DEFAULT_SIZE.height,
    path: options.dataDir,
    file: "window-state.json",
    // 恢复最大化或全屏也会让隐藏的窗口显示出来。
    maximize: !options.isE2E,
    fullScreen: !options.isE2E,
  });
  const window = new BrowserWindow({
    title: "SoloLog",
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    autoHideMenuBar: true,
    ...windowChrome(),
    webPreferences: {
      preload: options.preload,
      // 隐藏窗口在 Windows 上每秒只绘制一帧，离屏渲染让 Playwright 能正常等待动画和点击。
      offscreen: options.isE2E,
      backgroundThrottling: !options.isE2E,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  state.manage(window);
  if (!options.isE2E) {
    window.once("ready-to-show", () => window.show());
  }

  // E-4 关窗口、退出应用（docs/architecture.md 第 9 节）：界面在 beforeunload 里拦下还没存好的关闭，存好（或在应用内问过）
  // 再自己 window.close()。will-prevent-unload 里不调 preventDefault：关闭照样被拦下，也不弹系统对话框。
  // 退出应用（macOS 的 Command+Q）被拦下时退出就停了：before-quit 里记下要退出，被拦下的窗口关掉以后接着退出。
  // 没被拦下的退出照常进行，不再多调一次；别的平台关掉最后一个窗口本来就退出（index.ts 的 window-all-closed）
  let quitting = false;
  let resumeQuit = false;
  const markQuitting = () => {
    quitting = true;
  };
  app.on("before-quit", markQuitting);
  window.webContents.on("will-prevent-unload", () => {
    resumeQuit = quitting;
    quitting = false;
  });
  window.on("closed", () => {
    app.off("before-quit", markQuitting);
    if (resumeQuit && process.platform === "darwin") {
      app.quit();
    }
  });

  const contents = window.webContents;
  // 第 9 节：界面是单页的，导航一律阻止（换文章只改地址里 # 后面的部分，不算导航）；外链交给系统浏览器
  contents.on("will-navigate", (event, url) => {
    event.preventDefault();
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  if (options.isDev) {
    contents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "F12") {
        contents.toggleDevTools();
        event.preventDefault();
      }
    });
  }

  await window.loadURL(options.url);
  return window;
}
