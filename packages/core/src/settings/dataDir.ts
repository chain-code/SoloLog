import os from "node:os";
import path from "node:path";

export const APP_DIR_NAME = "SoloLog";
/** 旧版（Tauri）的应用 ID，它的设置在应用数据目录下的这个文件夹里（C-6） */
const LEGACY_APP_ID = "com.chaincode.sololog";

export interface PlatformContext {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
}

function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === "win32" ? path.win32 : path.posix;
}

/** 系统的应用数据根目录：Windows 的 %APPDATA%，macOS 的 ~/Library/Application Support（PicGo 的配置也在这下面，C-3） */
export function appDataRoot(options: PlatformContext): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();
  const p = pathFor(platform);
  if (platform === "win32") {
    return env.APPDATA?.trim() || p.join(home, "AppData", "Roaming");
  }
  if (platform === "darwin") {
    return p.join(home, "Library", "Application Support");
  }
  return env.XDG_CONFIG_HOME?.trim() || p.join(home, ".config");
}

/**
 * 应用数据目录（docs/architecture.md 2.3 节）。开发模式用 SoloLog-dev，和安装版分开。
 * 环境变量 SOLOLOG_DATA_DIR 可以另外指定（测试用）。应用和 MCP 都用这个函数。
 */
export function resolveDataDir(options: PlatformContext & { dev?: boolean } = {}): string {
  const env = options.env ?? process.env;
  const override = env.SOLOLOG_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  const platform = options.platform ?? process.platform;
  return pathFor(platform).join(appDataRoot(options), options.dev ? `${APP_DIR_NAME}-dev` : APP_DIR_NAME);
}

/** 旧版设置文件的位置（C-6） */
export function legacySettingsFile(options: PlatformContext = {}): string {
  const platform = options.platform ?? process.platform;
  return pathFor(platform).join(appDataRoot(options), LEGACY_APP_ID, ".sololog-paths.json");
}
