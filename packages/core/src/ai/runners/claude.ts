import type { AiMode, AiToolEvent } from "../../contract/ai.ts";
import { jsonObjectOf } from "../../util/text.ts";

/**
 * Claude Code（docs/architecture.md 7.1 节，2.1.332 实测）：`claude -p`，提示词从标准输入给，输出 stream-json。
 * 平常关掉全部工具（`--tools ""`）、不连 MCP（`--strict-mcp-config` 又不给配置）、不存会话；
 * AI 搜索只放开 WebSearch、WebFetch（-p 下不放行会被拒绝）。
 */
export function args(mode: AiMode): string[] {
  const base = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
  const tail = ["--strict-mcp-config", "--no-session-persistence"];
  return mode === "search"
    ? [...base, "--tools", "WebSearch,WebFetch", ...tail, "--allowedTools", "WebSearch", "WebFetch"]
    : [...base, "--tools", "", ...tail];
}

export const versionArgs = ["--version"];

/**
 * 一行一个事件：init 带模型名；stream_event 里 text_delta 是新增的文字（思考、工具参数的增量不要；
 * 子任务的事件带 parent_tool_use_id，也不要）；result 带全文和用量，is_error 时 result 是出错的原因。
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
