import path from "node:path";
import type { AiModel, AiModelOptions, AiToolEvent } from "../../contract/ai.ts";
import { isPlainObject, jsonObjectOf } from "../../util/text.ts";
import { type McpServer, NOTE_TOOL_PREFIX, noteActivity, NOTES_SERVER } from "./notes.ts";

/**
 * DeepSeek Harness（docs/architecture.md 7.1 节，0.2.2-rc.5 实测）：`dsh --profile headless`，提示词从标准输入给（`-`），
 * `--json` 输出 NDJSON；只读、不等审批。只读模式只拦写，它的 headless 配置里还开着一堆工具，用 `--patch` 叠一层配置：
 * - 关掉所有工具：读写文件、跑命令、MCP 资源、子代理、工作流、技能、待办……不联网时（「测试」）再关掉网页工具，联网时只留它（A-1）。
 * - 问答时接上知识库：headless 里没有 mcp-manager 那一行（按 id 打开它不报错、也不生效），插进一行 MCP 客户端，
 *   只连应用自带的 MCP 服务（它的只读管不到 MCP 的进程，只读靠服务自己的 --read-only）。
 * - 不留痕：不存会话（会话记录、会话缓存里都有提示词原文）、不随请求上传会话日志；不另外花一次请求起标题；
 *   大的工具结果（长文章、大网页）它另存的全文放进这次的临时目录（默认放在系统的临时目录里、留 30 天）。
 * - 打开 credentials：headless 默认不读存好的凭据，不打开的话用户在它的 Models 页填的 key 用不上。
 * 插件的 id 按 `--dump-config` 找的（写错的 id 它不报错）。实测办法：`DSH_HOME` 指到临时目录、接口指到本机的假服务，
 * 看它发出来的请求：不联网时没有工具，联网时只有 web_search、web_fetch，问答时再接入只读知识库；结束后磁盘上没有提示词。
 */
const PATCH_FILE = "dsh.patch.yml";
/** MCP 服务最多等它启动这么久：不设的话卡住的服务要等两次 60 秒（启动完之前它一行都不输出），先撞上「一直没有输出」 */
const MCP_STARTUP_MS = 15_000;

const switched = (ids: string[], off: boolean) => ids.flatMap((id) => [`- id: ${id}`, `  disabled: ${off}`]);
const NO_TOOLS = [
  "tool-fs",
  "tool-fs-search",
  "tool-bash",
  "tool-pwsh",
  "tool-jobs",
  "tool-working-directory",
  "mcp-resources",
  "tool-skill",
  "tool-subagent",
  "tool-subagent-fork",
  "tool-subagent-control",
  "agent-team",
  "tool-agent-team",
  "tool-workflow",
  "tool-todo",
  "tool-goal",
];
const NO_TRACE = ["session-persistence-jsonl", "session-checkpoint-policy", "session-projection-cache", "session-log-deepseek", "session-title-llm"];
const COMMON = [...switched([...NO_TOOLS, ...NO_TRACE], true), ...switched(["credentials"], false)];

/** 字符串都写成 JSON 的样子（也是 YAML 的双引号字符串）：路径里的反斜杠、空格、引号都不用另外处理 */
const q = (value: string) => JSON.stringify(value);

function defaultModel({ model, effort }: AiModelOptions): string[] {
  if (!model) return [];
  return [
    "- id: agent-default-model",
    "  config:",
    "    provider: deepseek-official",
    `    model: ${q(model)}`,
    ...(effort ? [`    reasoningEffort: ${q(effort)}`] : []),
  ];
}

/** 插进去的 MCP 客户端（dsh-mcp-client）：起不来时它照样回答，只是没有知识库的工具 */
function notesServer(mcp: McpServer): string[] {
  return [
    "- insert:",
    "    - id: mcp-sololog",
    `      name: ${q("@deepseek-ai/dsh-mcp-client")}`,
    "      config:",
    `        serverName: ${NOTES_SERVER}`,
    "        transport: stdio",
    `        command: ${q(mcp.command)}`,
    "        args:",
    ...mcp.args.map((arg) => `          - ${q(arg)}`),
    "        env:",
    ...Object.entries(mcp.env).map(([key, value]) => `          ${q(key)}: ${q(value)}`),
    `        startupTimeoutMs: ${MCP_STARTUP_MS}`,
  ];
}

/** 拉起前写进这次的临时目录（scratch）的文件：叠加的配置 */
export function files(web: boolean, scratch: string, mcp?: McpServer, options: AiModelOptions = {}): Record<string, string> {
  const lines = [
    web ? `# SoloLog：只留网页搜索、抓取${mcp ? "和知识库" : ""}，不留会话` : "# SoloLog：没有工具、不留会话",
    ...COMMON,
    ...defaultModel(options),
    ...(web ? [] : switched(["tool-web"], true)),
    ...(mcp ? notesServer(mcp) : []),
    "- id: spill-local",
    "  config:",
    `    root: ${q(path.join(scratch, "spill"))}`,
    "",
  ];
  return { [PATCH_FILE]: lines.join("\n") };
}

/** scratch：这次的临时目录（files 写在这里） */
export function args(_web: boolean, scratch: string): string[] {
  return ["--profile", "headless", "--patch", path.join(scratch, PATCH_FILE), "--json", "--permission-mode", "read-only", "--approval-policy", "never", "-"];
}

export const versionArgs = ["-V"];

function field(node: unknown, ...keys: string[]): unknown {
  return keys.reduce<unknown>((item, key) => isPlainObject(item) ? item[key] : undefined, node);
}

function entries(node: unknown, ...keys: string[]): Record<string, unknown>[] {
  const items = field(node, ...keys);
  return Array.isArray(items) ? items.filter(isPlainObject) : [];
}

function effortValues(schema: unknown): string[] {
  return entries(schema, "anyOf").flatMap((option) => typeof option.const === "string" ? [option.const] : effortValues(option));
}

/** headless 的配置编号随插件变化。只沿官方 API key 插件的本地引用取模型和档位，排除账号线路。 */
export function models(stdout: string): AiModel[] {
  const defs = jsonObjectOf(stdout)?.$defs;
  const provider = entries(defs, "entry", "allOf").find((item) =>
    field(item, "if", "properties", "name", "const") === "@deepseek-ai/dsh-llm-deepseek-api-key",
  );
  const configs = entries(provider, "then", "properties", "config", "anyOf");
  return configs.flatMap(({ $ref }) => {
    const key = typeof $ref === "string" && /^#\/\$defs\/([^/]+)$/.exec($ref)?.[1];
    if (!key) return [];
    return entries(defs, key, "anyOf").flatMap(({ properties }) => {
      const efforts = effortValues(field(properties, "reasoningEffort"));
      return entries(properties, "models", "default").flatMap(({ id }) => typeof id === "string" ? [{ id, efforts }] : []);
    });
  });
}

/** 命令行方式要用 DeepSeek 的 API key（A-1）：缺 key、走账号线路时说清楚去哪里配 */
const KEY_HINT =
  "DeepSeek Harness 的命令行方式用不了桌面版的账号登录，要用 DeepSeek 的 API key：在终端里运行 dsh web，到网页的 Models 页填好 DEEPSEEK_API_KEY（或者把它设成环境变量），再回来点「测试」";

function errorText(error: { code?: unknown; message?: unknown } | undefined): string {
  const code = typeof error?.code === "string" ? error.code : "";
  const message = typeof error?.message === "string" ? error.message : "出错了";
  if (code === "MISSING_CREDENTIAL") {
    return `还没有配 DeepSeek 的 API key。${KEY_HINT}`;
  }
  if (code === "ACCOUNT_SIGN_IN_REQUIRED") {
    return `要登录 DeepSeek 账号才能用这条线路。${KEY_HINT}`;
  }
  return code ? `${message}（${code}）` : message;
}

const count = (value: unknown) => (typeof value === "number" ? value : 0);

/** 调网页工具（A-2 的「正在做什么」）：web_search 带搜索词（queries，几个用顿号连起来），web_fetch 带网址 */
function webActivity(tool: unknown, input: { queries?: unknown; url?: unknown } | undefined): AiToolEvent[] {
  if (tool === "web_search") {
    const queries = Array.isArray(input?.queries) ? input.queries.filter((query: unknown): query is string => typeof query === "string" && query.trim() !== "") : [];
    return [{ type: "activity", activity: queries.length > 0 ? { kind: "search", query: queries.join("、") } : { kind: "search" } }];
  }
  if (tool === "web_fetch") {
    return [{ type: "activity", activity: typeof input?.url === "string" && input.url ? { kind: "open", url: input.url } : { kind: "open" } }];
  }
  return [];
}

/**
 * 事件：session、status（phase 是 turn_start、step_start、step_end、turn_end）、thinking、text、tool_call、tool_result、final。
 * 不逐字给：text 在一步结束时给这一步的整段，所以等 final 再一起交出去，final 的 text 是回答，reason.kind 是 error 时
 * reason.error 有 code、message。用量在每一步的 step_end 上（输入算上缓存的），上网查的时候有好几步，加起来。没有模型名。
 * tool_call 是开始查知识库（tool 是 mcp__sololog__ 加工具名，input 是参数原样）、上网，tool_result 是调完了（A-2）。
 */
export function parser(): (line: string) => AiToolEvent[] {
  let usage: { input: number; output: number } | null = null;
  return (line) => {
    const event = jsonObjectOf(line);
    if (event?.type === "tool_call") {
      const tool = typeof event.tool === "string" ? event.tool : "";
      const activity = tool.startsWith(NOTE_TOOL_PREFIX) ? noteActivity(tool.slice(NOTE_TOOL_PREFIX.length), event.input) : null;
      return activity ? [{ type: "activity", activity }] : webActivity(tool, event.input as { queries?: unknown; url?: unknown } | undefined);
    }
    if (event?.type === "tool_result") {
      return [{ type: "activity", activity: { kind: "thinking" } }];
    }
    if (event?.type === "status" && event.phase === "step_end") {
      const step = event.usage as Record<string, unknown> | undefined;
      if (step) {
        usage = {
          input: (usage?.input ?? 0) + count(step.inputTokens) + count(step.cacheReadTokens) + count(step.cacheWriteTokens),
          output: (usage?.output ?? 0) + count(step.outputTokens),
        };
      }
      return [];
    }
    if (event?.type !== "final") {
      return [];
    }
    const reason = event.reason as { kind?: unknown; error?: { code?: unknown; message?: unknown } } | undefined;
    if (reason?.kind === "error") {
      return [{ type: "error", message: errorText(reason.error) }];
    }
    const done: AiToolEvent = { type: "done", text: typeof event.text === "string" ? event.text : "" };
    return usage ? [{ type: "usage", usage }, done] : [done];
  };
}
