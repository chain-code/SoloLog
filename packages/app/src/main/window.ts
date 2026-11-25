import { BrowserWindow, type BrowserWindowConstructorOptions, dialog, nativeTheme, session, shell } from "electron";
import windowStateKeeper from "electron-window-state";
import { isAllowedExternalUrl } from "./externalUrl.ts";

export interface MainWindowOptions {
  dataDir: string;
  isDev: boolean;
  url: string;
  preload: string;
}

/** 通用规则 3 的提示文字 */
const DISCARD_MESSAGE = "当前有未保存修改，继续将丢失这些修改。是否继续？";

/** D-2：第一次打开的大小、最小大小 */
export const DEFAULT_SIZE = { width: 1440, height: 920 };
export const MIN_SIZE = { width: 800, height: 560 };
/** 工具栏的高度（px），和界面 tokens.css 的 --toolbar-height 一致；窗口按钮按它对齐 */
export const TOOLBAR_HEIGHT = 52;

/** Windows 的窗口按钮画在工具栏右端，颜色随系统的浅色、深色 */
function titleBarOverlay(): Electron.TitleBarOverlay {
  return {
    color: "#00000000",
    symbolColor: nativeTheme.shouldUseDarkColors ? "#f5f5f7" : "#1d1d1f",
    height: TOOLBAR_HEIGHT,
  };
}

/** 标题栏和工具栏合一（docs/architecture.md 1.7 节） */
export function windowChrome(platform: NodeJS.Platform = process.platform): BrowserWindowConstructorOptions {
  if (platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 18, y: 18 },
      vibrancy: "sidebar",
      visualEffectState: "followWindow",
      backgroundColor: "#00000000",
    };
  }
  return {
    titleBarStyle: "hidden",
    titleBarOverlay: titleBarOverlay(),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1e1e1e" : "#ffffff",
  };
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
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  state.manage(window);
  window.once("ready-to-show", () => window.show());

  // E-4：有未保存的修改时关窗口、退出应用，先问。界面在 beforeunload 里同步地判断有没有未保存的修改、拦下关闭，
  // 这里接着问；选「放弃修改」就不理会它的拦截，照常关（Electron 文档里的 will-prevent-unload 做法）
  window.webContents.on("will-prevent-unload", (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning",
      message: DISCARD_MESSAGE,
      buttons: ["取消", "放弃修改"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });

  if (process.platform !== "darwin") {
    const updateOverlay = () => {
      if (!window.isDestroyed()) {
        window.setTitleBarOverlay(titleBarOverlay());
      }
    };
    nativeTheme.on("updated", updateOverlay);
    window.on("closed", () => nativeTheme.off("updated", updateOverlay));
  }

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
