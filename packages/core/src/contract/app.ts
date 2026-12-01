export interface AppInfo {
  version: string;
  platform: string;
  dataDir: string;
  isDev: boolean;
}

/**
 * 在各家 AI 工具里登记 MCP 服务的写法（C-8、M-1，docs/architecture.md 第 8 节）：用应用自己的程序以 Node 方式跑打好的
 * 单文件。available 为假：单文件还没打（开发模式下要先 npm run build:mcp）。
 */
export interface McpCommand {
  available: boolean;
  /** Claude Code、Codex 的一行登记命令，引号按这台电脑的命令行加 */
  claudeAdd: string;
  codexAdd: string;
  /** Codex 的 config.toml 里的一段 */
  codexToml: string;
  /** DeepSeek Harness 的 cordis.patch.yml 里的一段 */
  dshYaml: string;
  /** 通用的写法（mcpServers 一段 JSON） */
  json: string;
  /** 要留意的（路径里有命令行会展开的字符等），界面上显示 */
  warnings: string[];
}
