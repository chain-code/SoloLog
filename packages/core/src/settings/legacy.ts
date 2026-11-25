import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDirectory } from "../util/fsx.ts";
import { isPlainObject } from "../util/text.ts";
import { checkFolderSetting, checkVault } from "./vaultCheck.ts";

export interface LegacyPaths {
  vaultPath: string;
  deployRepoPath: string;
  hugoProjectPath: string;
  backupRootPath: string;
}

/** 旧版没有设置文件、或某一项是空的时候用的默认路径（旧版 server.rs 的 default_*_path） */
export function legacyDefaults(home = os.homedir()): { vaultPath: string; deployRepoPath: string } {
  return {
    vaultPath: path.join(home, "Desktop", "document"),
    deployRepoPath: path.join(home, "go", "src", "chain-code.github.io"),
  };
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(file, "utf8"));
    return isPlainObject(raw) ? raw : {};
  } catch {
    return null;
  }
}

/**
 * 读旧版（Tauri）的设置（C-6）。旧版用过的电脑上有它的数据目录：
 * 设置文件 .sololog-paths.json 里有的路径就用，没有或是空的就用旧版的默认路径（和旧版的行为一样）。
 * 带过来的路径照 C-1 检查：内容仓库按 K-1，部署仓库、Hugo 工程要是存在的目录，备份目录不存在时建好；不合格的那一项留空。
 * 旧版没在这台电脑上用过（连数据目录都没有）时返回 null。
 */
export async function readLegacyPaths(file: string, home = os.homedir()): Promise<LegacyPaths | null> {
  const saved = await readJson(file);
  if (saved === null && !(await isDirectory(path.dirname(file)))) {
    return null;
  }
  const text = (key: string): string => {
    const value = saved?.[key];
    return typeof value === "string" && path.isAbsolute(value.trim()) ? value.trim() : "";
  };
  const defaults = legacyDefaults(home);
  const vault = text("documentProjectPath") || defaults.vaultPath;
  const folder = async (value: string, label: string, create = false): Promise<string> => {
    const checked = await checkFolderSetting(value, label, { create });
    return checked.ok ? checked.path : "";
  };
  return {
    vaultPath: (await checkVault(vault)).ok ? path.resolve(vault) : "",
    deployRepoPath: await folder(text("chainCodeRepoPath") || defaults.deployRepoPath, "部署仓库"),
    hugoProjectPath: await folder(text("hugoProjectPath"), "Hugo 工程"),
    backupRootPath: await folder(text("backupRootPath"), "备份目录", true),
  };
}
