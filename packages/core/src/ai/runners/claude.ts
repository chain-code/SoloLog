import path from "node:path";
import { z } from "zod";
import type { AiModel, AiModelOptions, AiToolEvent } from "../../contract/ai.ts";
import { jsonObjectOf } from "../../util/text.ts";
import { noteReaders } from "../../contract/mcp.ts";
import { type McpServer, NOTE_TOOL_PREFIX, noteActivity, NOTES_SERVER } from "./notes.ts";

/** 问答时接知识库的配置文件（写进这次的临时目录，7.1 节） */
const MCP_CONFIG_FILE = "mcp.json";

/**
 * Claude Code（docs/architecture.md 7.1 节，2.1.334 实测）：`claude -p`，提示词从标准输入给，输出 stream-json。
 * 关掉全部内置工具（`--tools ""`）、只连给它的 MCP 服务（`--strict-mcp-config`，不给配置就是一个都不连）、不存会话；
 * 联网时（「测试」以外，A-1）放开 WebSearch、WebFetch；问答时（mcp）经配置文件接知识库，按 noteReaders 逐项放行
 * （-p 下不放行的会被拒绝：漏了 --read-only 时写的工具也用不了）。`--mcp-config` 后面能跟好几个文件，紧接着写别的选项
 */
export function args(web: boolean, scratch: string, _servers: readonly string[], mcp?: McpServer, options: AiModelOptions = {}): string[] {
  const allowed = [...(web ? ["WebSearch", "WebFetch"] : []), ...(mcp ? noteReaders.map((tool) => `${NOTE_TOOL_PREFIX}${tool}`) : [])];
  return [
    "-p",
    ...(options.model ? ["--model", options.model] : []),
    ...(options.effort ? ["--effort", options.effort] : []),
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--tools",
    web ? "WebSearch,WebFetch" : "",
    ...(mcp ? ["--mcp-config", path.join(scratch, MCP_CONFIG_FILE)] : []),
    "--strict-mcp-config",
    "--no-session-persistence",
    ...(allowed.length > 0 ? ["--allowedTools", ...allowed] : []),
  ];
}

/** 问答时写进临时目录的 MCP 配置：用文件不用命令行里的 JSON（npm 装的 claude.cmd 要经 cmd.exe，引号难办） */
export function files(_web: boolean, _scratch: string, mcp?: McpServer): Record<string, string> {
  if (!mcp) {
    return {};
  }
  return { [MCP_CONFIG_FILE]: JSON.stringify({ mcpServers: { [NOTES_SERVER]: { type: "stdio", command: mcp.command, args: mcp.args, env: mcp.env } } }) };
}

export const versionArgs = ["--version"];

const initialized = z.object({
  type: z.literal("control_response"),
  response: z.object({
    request_id: z.literal("1"),
    subtype: z.literal("success"),
    response: z.object({ models: z.array(z.unknown()) }),
  }),
});
const modelInfo = z.object({
  resolvedModel: z.string().nullish(),
  value: z.string().optional(),
  supportedEffortLevels: z.array(z.string()).catch([]),
});

/** AI-03 只取本次 initialize 回包里的型号和逐模型档位，跳过没有具体型号的 default 别名。 */
export function models(stdout: string): AiModel[] {
  for (const line of stdout.split("\n")) {
    const result = initialized.safeParse(jsonObjectOf(line));
    if (!result.success) continue;
    return result.data.response.response.models.flatMap((row) => {
      const model = modelInfo.safeParse(row).data;
      if (!model) return [];
      const id = model.resolvedModel || model.value;
      return id && id !== "default" ? [{ id, efforts: model.supportedEffortLevels }] : [];
    });
  }
  return [];
}

/** assistant 事件里调了工具（A-2 的「正在做什么」）：WebSearch 带搜索词，WebFetch 带网址，知识库工具见 noteActivity */
function toolActivities(message: unknown): AiToolEvent[] {
  const content = (message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) {
    return [];
  }
  return content.flatMap((block: unknown): AiToolEvent[] => {
    const { type, name, input } = (block ?? {}) as { type?: unknown; name?: unknown; input?: { query?: unknown; url?: unknown } };
    if (type !== "tool_use" || typeof name !== "string") {
      return [];
    }
    if (name === "WebSearch") {
      return [{ type: "activity", activity: typeof input?.query === "string" && input.query ? { kind: "search", query: input.query } : { kind: "search" } }];
    }
    if (name === "WebFetch") {
      return [{ type: "activity", activity: typeof input?.url === "string" && input.url ? { kind: "open", url: input.url } : { kind: "open" } }];
    }
    const activity = name.startsWith(NOTE_TOOL_PREFIX) ? noteActivity(name.slice(NOTE_TOOL_PREFIX.length), input) : null;
    return activity ? [{ type: "activity", activity }] : [];
  });
}

/**
 * 一行一个事件：init 带模型名；stream_event 里 text_delta 是新增的文字（思考、工具参数的增量不要；
 * 子任务的事件带 parent_tool_use_id，也不要）；assistant 事件里调了工具是开始查知识库、上网，user 事件带回
 * tool_result 是查完了（A-2）；result 带全文（最后一段回答）和用量，is_error 时 result 是出错的原因。
 */
export function parser(): (line: string) => AiToolEvent[] {
  let model: string | undefined;
  let text = "";
  return (line) => {
    const event = jsonObjectOf(line);
    if (!event) {
      return [];
    }
    if (event.type === "system" && event.subtype === "init" && typeof event.model === "string") {
      model = event.model;
      return [];
    }
    if (event.type === "stream_event" && !event.parent_tool_use_id) {
      const inner = event.event as { type?: unknown; delta?: { type?: unknown; text?: unknown } } | undefined;
      if (inner?.type === "content_block_delta" && inner.delta?.type === "text_delta" && typeof inner.delta.text === "string" && inner.delta.text) {
        text += inner.delta.text;
        return [{ type: "delta", text: inner.delta.text }];
      }
      return [];
    }
    if (event.type === "assistant" && !event.parent_tool_use_id) {
      return toolActivities(event.message);
    }
    if (event.type === "user" && !event.parent_tool_use_id) {
      const content = (event.message as { content?: unknown } | undefined)?.content;
      const toolResult = Array.isArray(content) && content.some((block: unknown) => (block as { type?: unknown } | null)?.type === "tool_result");
      return toolResult ? [{ type: "activity", activity: { kind: "thinking" } }] : [];
    }
    if (event.type !== "result") {
      return [];
    }
    const events: AiToolEvent[] = [];
    const usage = event.usage as Record<string, unknown> | undefined;
    if (usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number") {
      // 输入算上走缓存的部分（缓存读取、写入）：这一次一共交给模型多少
      const cached = [usage.cache_read_input_tokens, usage.cache_creation_input_tokens].reduce<number>((sum, value) => sum + (typeof value === "number" ? value : 0), 0);
      const input = usage.input_tokens + cached;
      events.push({ type: "usage", usage: { input, output: usage.output_tokens } });
    }
    if (event.is_error === true || event.subtype !== "success") {
      const reason = typeof event.result === "string" && event.result.trim() ? event.result.trim() : String(event.subtype ?? "出错了");
      events.push({ type: "error", message: reason });
      return events;
    }
    const final = typeof event.result === "string" && event.result ? event.result : text;
    events.push({ type: "done", text: final, ...(model ? { model } : {}) });
    return events;
  };
}
