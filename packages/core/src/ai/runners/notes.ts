import type { AiActivity } from "../../contract/ai.ts";

/**
 * 问答时交给 AI 工具的知识库（A-1、A-2，docs/architecture.md 7.1 节）：应用自带的 MCP 服务以只读方式（M-4）跑，
 * 三个工具各家都逐个放行。这里是三个 runner 共用的部分。
 */

/** 一个 MCP 服务怎么拉起：命令（应用的程序）、参数（单文件、--vault、--read-only）、叠加的环境变量 */
export interface McpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** 登记给 AI 工具时的名字（和设置的「MCP 服务」页给外部工具的写法一样，C-8） */
export const NOTES_SERVER = "sololog";

/** Claude Code、DeepSeek Harness 给 MCP 工具起的名字：mcp__<服务>__<工具> */
export const NOTE_TOOL_PREFIX = `mcp__${NOTES_SERVER}__`;

/** 只读方式的全部工具（M-4） */
export const NOTE_TOOLS = ["search_notes", "read_note", "list_tree", "read_guide"] as const;

/** 调了知识库的工具时界面那行写什么（A-2）：搜索带关键词，读文章带路径（首页是空串），看目录树、读约定只写在查；别的工具是 null */
export function noteActivity(tool: string, input: unknown): AiActivity | null {
  const args = (input ?? {}) as { query?: unknown; path?: unknown };
  switch (tool) {
    case "search_notes":
      return typeof args.query === "string" && args.query.trim() ? { kind: "notes", query: args.query.trim() } : { kind: "notes" };
    case "list_tree":
    case "read_guide":
      return { kind: "notes" };
    case "read_note":
      return typeof args.path === "string" ? { kind: "read", path: args.path.trim() } : { kind: "read" };
    default:
      return null;
  }
}
