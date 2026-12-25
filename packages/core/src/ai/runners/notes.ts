import type { AiActivity } from "../../contract/ai.ts";

/** 一个 MCP 服务怎么拉起：命令（应用的程序）、参数（单文件、--vault、--read-only）、叠加的环境变量 */
export interface McpServer {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** 内置问答与外部 MCP 登记共用的服务名。 */
export const NOTES_SERVER = "sololog";

/** Claude Code、DeepSeek Harness 给 MCP 工具起的名字：mcp__<服务>__<工具> */
export const NOTE_TOOL_PREFIX = `mcp__${NOTES_SERVER}__`;

function textArgument(input: unknown, key: "path" | "query") {
  const value = (input as Record<string, unknown> | null)?.[key];
  return typeof value === "string" ? value.trim() : undefined;
}

/** 调了知识库的工具时界面那行写什么（A-2）：搜索带关键词，读文章带路径（首页是空串），看目录树、读约定只写在查；别的工具是 null */
export function noteActivity(tool: string, input: unknown): AiActivity | null {
  switch (tool) {
    case "search_notes": {
      const query = textArgument(input, "query");
      return query ? { kind: "notes", query } : { kind: "notes" };
    }
    case "list_tree":
    case "read_guide":
      return { kind: "notes" };
    case "read_note": {
      const path = textArgument(input, "path");
      return path === undefined ? { kind: "read" } : { kind: "read", path };
    }
    default:
      return null;
  }
}
