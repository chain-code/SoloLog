import type { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import path from "node:path";
import { type MenuItem, resolveDataDir, type SecretCipher } from "@sololog/core";
import { app, type BrowserWindow, dialog, Menu, safeStorage, shell } from "electron";
import { dataDirForMcp, type McpLaunch } from "./mcpCommand.ts";
import type { Platform } from "./router.ts";

export interface PlatformOptions {
  dataDir: string;
  isDev: boolean;
  events: EventEmitter;
  getWindow(): BrowserWindow | null;
}

/**
 * 路由用的平台能力的 Electron 实现：应用信息、系统文件夹选择器（C-1、K-2）、系统浏览器（R-5）、
 * 原生右键菜单（L-8、L-11）、起 MCP 服务的命令（C-8）。
 */
export function createPlatform(options: PlatformOptions): Platform {
  return {
    events: options.events,
    appInfo: () => ({
      version: app.getVersion(),
      platform: process.platform,
      dataDir: options.dataDir,
      isDev: options.isDev,
    }),
    async pickFolder(title) {
      const window = options.getWindow();
      const dialogOptions: Electron.OpenDialogOptions = { title, properties: ["openDirectory", "createDirectory"] };
      const result = window
        ? await dialog.showOpenDialog(window, dialogOptions)
        : await dialog.showOpenDialog(dialogOptions);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    openExternal: (url) => shell.openExternal(url),
    mcpLaunch: () => mcpLaunch(options.dataDir),
    popupMenu(items: MenuItem[]) {
      return new Promise((resolve) => {
        const menu = Menu.buildFromTemplate(
          items.map((item) =>
            item.separator
              ? { type: "separator" as const }
              : { label: item.label, enabled: item.enabled !== false, click: () => resolve(item.id) },
          ),
        );
        const window = options.getWindow();
        // 菜单关掉时还没点任何一项就是没选；有的平台点击的回调晚于关掉的回调，所以稍等一下
        menu.popup({ ...(window ? { window } : {}), callback: () => setTimeout(() => resolve(null), 80) });
      });
    },
  };
}

/**
 * MCP 服务在这台电脑上的位置（M-1、C-8，docs/architecture.md 第 8 节）：应用自己的程序 + 打好的单文件。
 * 安装版的单文件在 resources/mcp/；开发时在 packages/mcp/dist/（npm run build:mcp 打出来的），
 * 按主进程的包（packages/app/out/main/）找，不按 getAppPath（直接用 electron 跑 out/main/index.js 时它是 out/main）。
 * 问答时交给 AI 工具的也是它（A-1，7.1 节）。
 */
export function mcpLaunch(dataDir: string): McpLaunch {
  const script = app.isPackaged
    ? path.join(process.resourcesPath, "mcp", "sololog-mcp.mjs")
    : path.resolve(import.meta.dirname, "..", "..", "..", "mcp", "dist", "sololog-mcp.mjs");
  // MCP 不带参数时用安装版默认的数据目录；应用用的不是它（开发模式、SOLOLOG_DATA_DIR）就在命令里告诉 MCP
  const override = dataDirForMcp(dataDir, resolveDataDir({ dev: false, env: { ...process.env, SOLOLOG_DATA_DIR: "" } }), process.platform);
  return { command: process.execPath, script, available: existsSync(script), ...(override ? { dataDir: override } : {}) };
}

/** Electron 的回收站（L-10、L-11），交给 core 用 */
export function trashItem(file: string): Promise<void> {
  return shell.trashItem(file);
}

/**
 * 系统的加密（X-5，docs/architecture.md 3.7 节）：Electron 的 safeStorage（Windows 是 DPAPI，macOS 是钥匙串），
 * 交给 core 存、读图床的密钥。只在主进程里用，要在应用 ready 之后调（core 用到时才调）。
 */
export const secretCipher: SecretCipher = {
  available: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plain) => safeStorage.encryptString(plain),
  decrypt: (encrypted) => safeStorage.decryptString(Buffer.from(encrypted)),
};
