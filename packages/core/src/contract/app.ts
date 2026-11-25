export interface AppInfo {
  version: string;
  platform: string;
  dataDir: string;
  isDev: boolean;
}

/**
 * 登记 MCP 服务用的命令（C-8、M-1，docs/architecture.md 第 8 节）：用应用自己的程序以 Node 方式跑打好的单文件。
 * available 为假：单文件还没打（开发模式下要先 npm run build:mcp）。
 */
export interface McpCommand {
  /** 程序、参数、环境变量：其他客户端照这三项填 */
  command: string;
  args: string[];
  env: Record<string, string>;
  available: boolean;
  /** Claude Code 的一行登记命令，引号按这台电脑的命令行加 */
  claudeAdd: string;
  /** 配置文件里的写法（mcpServers 一段 JSON） */
  json: string;
  /** 要留意的（路径里有命令行会展开的字符等），界面上显示 */
  warnings: string[];
}

/** 找不到 Typora 时界面给的下载地址（E-11） */
export const TYPORA_DOWNLOAD_URL = "https://typora.io/#download";
