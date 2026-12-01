import path from "node:path";
import type { AiMode, AiToolEvent } from "../../contract/ai.ts";
import { jsonObjectOf } from "../../util/text.ts";

/**
 * DeepSeek Harness（docs/architecture.md 7.1 节，0.2.2-rc.5 实测）：`dsh --profile headless`，提示词从标准输入给（`-`），
 * `--json` 输出 NDJSON；只读、不等审批。只读模式只拦写，它的 headless 配置里还开着一堆工具，用 `--patch` 叠一层配置：
 * - 关掉所有工具：读写文件、跑命令、MCP、子代理、工作流、技能、待办……平常再关掉网页工具（AI 搜索只留它）。
 * - 不留痕：不存会话（会话记录、会话缓存里都有提示词原文）、不随请求上传会话日志；不另外花一次请求起标题。
 * - 打开 credentials：headless 默认不读存好的凭据，不打开的话用户在它的 Models 页填的 key 用不上。
 * 插件的 id 按 `--dump-config` 找的（写错的 id 它不报错）。实测办法：`DSH_HOME` 指到临时目录、接口指到本机的假服务，
 * 看它发出来的请求：平常没有工具，AI 搜索只有 web_search、web_fetch，都只发一次；结束后磁盘上没有提示词。
 */
const PATCH_FILE = "dsh.patch.yml";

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

const PATCHES: Record<AiMode, string> = {
  ask: ["# SoloLog：没有工具、不留会话", ...COMMON, ...switched(["tool-web"], true), ""].join("\n"),
  search: ["# SoloLog：AI 搜索只留网页搜索、抓取，不留会话", ...COMMON, ""].join("\n"),
};

/** 拉起前写进这次的临时目录的文件（叠加的配置） */
export function files(mode: AiMode): Record<string, string> {
  return { [PATCH_FILE]: PATCHES[mode] };
}

/** scratch：这次的临时目录（files 写在这里） */
export function args(mode: AiMode, scratch: string): string[] {
  return ["--profile", "headless", "--patch", path.join(scratch, PATCH_FILE), "--json", "--permission-mode", "read-only", "--approval-policy", "never", "-"];
}

export const versionArgs = ["-V"];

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

/**
 * 事件：session、status（phase 是 turn_start、step_start、step_end、turn_end）、thinking、text、final。不逐字给：text 在一步
 * 结束时给这一步的整段，所以等 final 再一起交出去，final 的 text 是回答，reason.kind 是 error 时 reason.error 有 code、message。
 * 用量在每一步的 step_end 上（输入算上缓存的），AI 搜索有好几步，加起来。没有模型名。
 */
export function parser(): (line: string) => AiToolEvent[] {
  let usage: { input: number; output: number } | null = null;
  return (line) => {
    const event = jsonObjectOf(line);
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
