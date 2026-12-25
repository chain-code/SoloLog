import { z } from "zod";
import { type AiActivity, type AiModel, type AiModelOptions, type AiToolEvent, allowedCodexEffort } from "../../contract/ai.ts";
import { jsonObjectOf } from "../../util/text.ts";
import { type McpServer, noteActivity, NOTES_SERVER } from "./notes.ts";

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
 * 网页搜索只在联网时（「测试」以外，A-1）打开，不联网时关掉（它默认开着）；它登记的 MCP 服务（servers，先用 listServersArgs
 * 列出来）按名字逐个关掉：`-c mcp_servers={}` 关不住，Codex 的配置是逐键合并的。问答时（mcp）另外加上知识库（notesServer）。
 * 实测办法同 DeepSeek Harness（接口指到本机的假服务，看它给模型哪些工具）：新的模型走 code mode，工具藏在 exec 里，另外假装
 * 模型去调——没有命令、看图、别的 MCP 的工具，改文件的 apply_patch 被沙箱拒绝，网页搜索只有联网时有。
 */
export function args(web: boolean, _scratch: string, servers: readonly string[], mcp?: McpServer, options: AiModelOptions = {}): string[] {
  const overrides = [
    ...(options.effort ? [`model_reasoning_effort=${options.effort}`] : []),
    ...FEATURES_OFF.map((name) => `features.${name}=false`),
    "agents.enabled=false",
    ...servers.map((name) => `mcp_servers.${name}.enabled=false`),
    ...(mcp ? notesServer(mcp, servers) : []),
    `web_search=${web ? "live" : "disabled"}`,
  ];
  return [
    "exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral",
    ...(options.model ? ["--model", options.model] : []),
    ...overrides.flatMap((value) => ["-c", value]),
    "-",
  ];
}

/**
 * 接知识库时的名字：不用 sololog（用户很可能已经把 SoloLog 登记成这个名字，C-8；同名的配置会逐键合并进来，还会被上面按名字
 * 关掉），也避开它登记的其他名字
 */
function notesServerName(servers: readonly string[]): string {
  const base = `${NOTES_SERVER}_app`;
  let name = base;
  for (let n = 2; servers.includes(name); n += 1) {
    name = `${base}${n}`;
  }
  return name;
}

/**
 * 问答时接知识库（0.172.0 实测）：值写成 JSON（也是合法的 TOML，经 cmd.exe 转过也原样）。环境变量只给白名单里的，所以要的都写上。
 * required：等它握手完再开始（不然只等约 1 秒，没起来的服务这一轮里整个不存在；起不来时报错退出，而不是悄悄不用）；
 * omit_tools_from deferred：工具直接给模型（默认延后加载，模型只看到说明的第一行，要自己去找工具）
 */
function notesServer(mcp: McpServer, servers: readonly string[]): string[] {
  const key = `mcp_servers.${notesServerName(servers)}`;
  return [
    `${key}.command=${JSON.stringify(mcp.command)}`,
    `${key}.args=${JSON.stringify(mcp.args)}`,
    ...Object.entries(mcp.env).map(([name, value]) => `${key}.env.${name}=${JSON.stringify(value)}`),
    `${key}.required=true`,
    `${key}.omit_tools_from=${JSON.stringify(["deferred"])}`,
  ];
}

export const versionArgs = ["--version"];

const visibleModel = z.object({
  slug: z.string(),
  visibility: z.literal("list"),
  supported_reasoning_levels: z.array(z.object({ effort: z.string() })).catch([]),
});

/** AI-03 只列出本机 Codex 标为 list 的模型。 */
export function models(stdout: string): AiModel[] {
  const rows = jsonObjectOf(stdout)?.models;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => {
    const model = visibleModel.safeParse(row).data;
    if (!model) return [];
    const efforts = model.supported_reasoning_levels.map(({ effort }) => effort).filter(allowedCodexEffort);
    return [{ id: model.slug, efforts }];
  });
}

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
 * item.completed 里的 agent_message 是一整段文字，不逐字给：上网查的时候有好几条（前面是过程说明），最后一条是答案，
 * 所以等 turn.completed（带用量）再一起交出去。没有模型名。turn.failed、error 是出错。
 * web_search 这一项开始是开始上网（这时搜索词还是空的，有就带上），完了是上网完了；mcp_tool_call 这一项是调知识库
 * （tool 不带前缀，arguments 是参数；只接了知识库这一个 MCP 服务，它登记的都关了）（A-2 的「正在做什么」）。
 */
export function parser(): (line: string) => AiToolEvent[] {
  let last = "";
  return (line) => {
    const event = jsonObjectOf(line);
    if (!event) {
      return [];
    }
    if (event.type === "item.started" || event.type === "item.completed") {
      const item = event.item as { type?: unknown; text?: unknown; query?: unknown; tool?: unknown; arguments?: unknown } | undefined;
      if (item?.type === "web_search") {
        const started: AiActivity = typeof item.query === "string" && item.query ? { kind: "search", query: item.query } : { kind: "search" };
        return [{ type: "activity", activity: event.type === "item.started" ? started : { kind: "thinking" } }];
      }
      if (item?.type === "mcp_tool_call") {
        const activity = event.type === "item.started" ? noteActivity(typeof item.tool === "string" ? item.tool : "", item.arguments) : { kind: "thinking" as const };
        return activity ? [{ type: "activity", activity }] : [];
      }
      if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") {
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
