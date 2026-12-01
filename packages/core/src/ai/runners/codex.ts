import type { AiMode, AiToolEvent } from "../../contract/ai.ts";
import { jsonObjectOf } from "../../util/text.ts";

/** 会给模型工具的功能，都关掉（认不得的名字 Codex 不报错，换了版本也不会坏） */
const FEATURES_OFF = [
  "shell_tool",
  "unified_exec",
  "view_image",
  "multi_agent",
  "multi_agent_v2",
  "goals",
  "apps",
  "plugins",
  "image_generation",
  "computer_use",
  "browser_use",
  "in_app_browser",
  "code_mode",
  "memories",
  "sleep_tool",
  "tool_suggest",
  "skill_search",
];

/**
 * Codex（docs/architecture.md 7.1 节，0.172.0 实测）：`codex exec`，提示词从标准输入给（参数 `-`），输出 JSONL。
 * 只读的沙箱、不要求是 git 仓库、不存会话；命令行、看图、子代理、插件、ChatGPT 的应用这些工具都关掉，所以也读不到本机文件；
 * 网页搜索平常关掉（它默认开着），AI 搜索才打开；它登记的 MCP 服务（servers，先用 listServersArgs 列出来）按名字逐个关掉：
 * `-c mcp_servers={}` 关不住，Codex 的配置是逐键合并的。实测办法同 DeepSeek Harness（接口指到本机的假服务，看它给模型哪些
 * 工具）：新的模型走 code mode，工具藏在 exec 里，另外假装模型去调——没有命令、看图、MCP 的工具，改文件的 apply_patch 被沙箱
 * 拒绝，网页搜索只有 AI 搜索时有。
 */
export function args(mode: AiMode, _scratch: string, servers: readonly string[]): string[] {
  const overrides = [
    ...FEATURES_OFF.map((name) => `features.${name}=false`),
    "agents.enabled=false",
    ...servers.map((name) => `mcp_servers.${name}.enabled=false`),
    `web_search=${mode === "search" ? "live" : "disabled"}`,
  ];
  return ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", ...overrides.flatMap((value) => ["-c", value]), "-"];
}

export const versionArgs = ["--version"];

/** 插件带的服务不用列（插件已经关了）：它们不在配置文件里，按名字去关 Codex 会报配置错误 */
export const listServersArgs = ["mcp", "list", "--json", "-c", "features.plugins=false"];

/** `codex mcp list --json` 的输出里登记的服务的名字；认不出来、名字里有拼不进 -c 的字符时是 null（不能保证关得掉） */
export function serverNames(stdout: string): string[] | null {
  try {
    const list: unknown = JSON.parse(stdout);
    if (!Array.isArray(list)) {
      return null;
    }
    const names = list.map((item: unknown) => (item as { name?: unknown } | null)?.name);
    return names.every((name): name is string => typeof name === "string" && /^[\w-]+$/.test(name)) ? names : null;
  } catch {
    return null;
  }
}

/**
 * item.completed 里的 agent_message 是一整段文字，不逐字给：AI 搜索时有好几条（前面是过程说明），最后一条是答案，
 * 所以等 turn.completed（带用量）再一起交出去。没有模型名。turn.failed、error 是出错。
 */
export function parser(): (line: string) => AiToolEvent[] {
  let last = "";
  return (line) => {
    const event = jsonObjectOf(line);
    if (!event) {
      return [];
    }
    if (event.type === "item.completed") {
      const item = event.item as { type?: unknown; text?: unknown } | undefined;
      if (item?.type === "agent_message" && typeof item.text === "string") {
        last = item.text;
      }
      return [];
    }
    if (event.type === "turn.completed") {
      const usage = event.usage as Record<string, unknown> | undefined;
      const events: AiToolEvent[] = [];
      if (usage && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number") {
        events.push({ type: "usage", usage: { input: usage.input_tokens, output: usage.output_tokens } });
      }
      events.push({ type: "done", text: last });
      return events;
    }
    if (event.type === "turn.failed" || event.type === "error") {
      const error = event.error as { message?: unknown } | undefined;
      const message = typeof error?.message === "string" ? error.message : typeof event.message === "string" ? event.message : "出错了";
      return [{ type: "error", message }];
    }
    return [];
  };
}
