import type { McpCommand } from "@sololog/core";

/** MCP 服务在这台电脑上的位置（platform.ts 给）：应用的程序、打好的单文件、单文件在不在 */
export interface McpLaunch {
  command: string;
  script: string;
  available: boolean;
  /**
   * 应用现在用的数据目录和安装版默认的不一样（开发模式的 SoloLog-dev、环境变量 SOLOLOG_DATA_DIR）时给出：
   * MCP 也要用它，不然读的是安装版的设置、打开的是另一个内容仓库（M5 核查）。
   */
  dataDir?: string;
}

export const MCP_SERVER_NAME = "sololog";

/**
 * 应用的数据目录要不要告诉 MCP（M5 核查）：MCP 不带参数时用安装版默认的数据目录；应用用的和它一样就不用说，
 * 不一样（开发模式的 SoloLog-dev、环境变量 SOLOLOG_DATA_DIR）就返回应用的。Windows、macOS 上不分大小写比较。
 */
export function dataDirForMcp(appDataDir: string, installedDefault: string, platform: string): string | undefined {
  const same = platform === "linux" ? appDataDir === installedDefault : appDataDir.toLowerCase() === installedDefault.toLowerCase();
  return same ? undefined : appDataDir;
}

/** 环境变量的值只有这些字符时不用加引号 */
const PLAIN = /^[A-Za-z0-9_.-]*$/;

/**
 * 命令行里的一个参数加上引号。Windows 用双引号：PowerShell、cmd 都认，Windows 的路径里不会有双引号；
 * macOS、Linux 用单引号（zsh 的双引号里 $、! 会被展开），里面的单引号写成 '\''。
 */
export function quoteArg(value: string, platform: string): string {
  return platform === "win32" ? `"${value}"` : `'${value.replaceAll("'", "'\\''")}'`;
}

function envArg(key: string, value: string, platform: string): string {
  return PLAIN.test(value) ? `${key}=${value}` : quoteArg(`${key}=${value}`, platform);
}

/**
 * 登记 MCP 用的命令（C-8）。Claude Code：选项都放在名字前面，名字不紧跟在 --env 后面（会被当成又一个 KEY=value）；
 * --scope user 让所有项目里都能用；-- 后面是程序和参数，原样交给服务。配置文件的写法贴进文件，不经过命令行。
 */
export function mcpCommandOf(launch: McpLaunch, platform: string): McpCommand {
  const args = [launch.script];
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: "1", ...(launch.dataDir ? { SOLOLOG_DATA_DIR: launch.dataDir } : {}) };
  const claudeAdd = [
    "claude mcp add",
    ...Object.entries(env).map(([key, value]) => `--env ${envArg(key, value, platform)}`),
    "--transport stdio --scope user",
    MCP_SERVER_NAME,
    "--",
    ...[launch.command, ...args].map((arg) => quoteArg(arg, platform)),
  ].join(" ");
  const json = JSON.stringify({ mcpServers: { [MCP_SERVER_NAME]: { command: launch.command, args, env } } }, null, 2);
  const warnings: string[] = [];
  // Windows 的双引号里，PowerShell 会展开 $变量、把反引号当转义符，cmd 会展开 %变量%（M5 核查）
  if (platform === "win32" && [launch.command, ...args, ...Object.values(env)].some((value) => /[$`%]/.test(value))) {
    warnings.push("路径里有 $、` 或 %：贴进 PowerShell、cmd 时会被当成变量或转义符，一行命令会坏。请用下面配置文件的写法。");
  }
  if (launch.dataDir) {
    warnings.push(`应用现在用的数据目录不是安装版默认的（开发模式或另外指定的）：命令里带上了 SOLOLOG_DATA_DIR=${launch.dataDir}，MCP 才会读同一份设置。`);
  }
  return { command: launch.command, args, env, available: launch.available, claudeAdd, json, warnings };
}
