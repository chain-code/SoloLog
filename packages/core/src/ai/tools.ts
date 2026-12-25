import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AI_TOOL_INFO, AI_TOOLS, supportsAiOptions, type AiStatus, type AiActivity, type AiModelOptions, type AiTool, type AiToolEvent, type AiToolStatus, type AiUsage } from "../contract/ai.ts";
import { AppError, isAppError } from "../contract/errors.ts";
import { resolveProgram, runStreaming, tail } from "../jobs/process.ts";
import type { Logger } from "../logger.ts";
import { isFile } from "../util/fsx.ts";
import { probeModels } from "./catalog.ts";
import * as claude from "./runners/claude.ts";
import * as codex from "./runners/codex.ts";
import * as dsh from "./runners/dsh.ts";
import type { McpServer } from "./runners/notes.ts";

export type { McpServer } from "./runners/notes.ts";

/** 每个工具的 runner：拼参数、把它的流式输出翻成统一的事件（runners/*，docs/architecture.md 7.1 节） */
interface ToolRunner {
  /**
   * web：放开网页搜索、抓取；servers：要关掉的它登记的 MCP 服务（listServersArgs 列出来的）；
   * mcp：问答时接的知识库（应用自带的 MCP 服务，只读）
   */
  args(web: boolean, scratch: string, servers: readonly string[], mcp?: McpServer, options?: AiModelOptions): string[];
  versionArgs: readonly string[];
  parser(): (line: string) => AiToolEvent[];
  /** 列出它登记的 MCP 服务，拉起时逐个关掉（Codex 没有一次全关的办法）；输出认不出来时 serverNames 是 null */
  listServersArgs?: readonly string[];
  serverNames?(stdout: string): string[] | null;
  /** 拉起前写进这次的临时目录（scratch）的文件（Claude Code 的 MCP 配置、DeepSeek Harness 叠加的配置） */
  files?(web: boolean, scratch: string, mcp?: McpServer, options?: AiModelOptions): Record<string, string>;
}

const RUNNERS: Record<AiTool, ToolRunner> = { claude, codex, dsh };

/** 拉起后这么久还没有任何输出算失败（7.1 节） */
export const NO_OUTPUT_MS = 120_000;
/** 取版本、列 MCP 服务最多等这么久（DeepSeek Harness 要先起它自己的程序，一两秒） */
const VERSION_TIMEOUT_MS = 20_000;
/** 给完回答以后进程还没退：再等这么久就结束它，回答照样算数 */
const DONE_GRACE_MS = 3_000;

/** 没找到命令（A-1、A-2）：说明是哪个工具、去哪里看 */
export function toolNotFound(tool: AiTool): AppError {
  const { name, command } = AI_TOOL_INFO[tool];
  return new AppError("command_not_found", `没找到 ${name} 的命令 ${command}：先装好、在终端里登录一次，再到设置的「AI 助手」页点「测试」`, {
    command,
  });
}

/**
 * DeepSeek Harness 的 dsh 一般不在 PATH 里，按安装位置找（A-1）。Windows 是安装目录里的 dsh.cmd；
 * macOS 是照 Windows 安装目录的结构推的位置〔待验证：M7，Mac〕
 */
export function dshInstallPaths(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string[] {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return [path.join(local, "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd")];
  }
  if (platform === "darwin") {
    return ["/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"];
  }
  return [];
}

/**
 * 找一个工具的命令（A-1，7.1 节）：先按 PATH 找（which，Windows 上补 .exe、.cmd；PowerShell 用的 .ps1 不用，换成同目录的 .cmd），
 * DeepSeek Harness 再按安装位置找。override 是测试用的假工具（没打包时的 SOLOLOG_AI_TOOL_PATH）：三个工具都用它
 */
async function onPathCommand(tool:AiTool) {
  const command=await resolveProgram(AI_TOOL_INFO[tool].command);
  if(!command || !/\.ps1$/i.test(command))return command;
  const cmd=command.replace(/\.ps1$/i,".cmd");
  return (await isFile(cmd))?cmd:null;
}

export async function findTool(tool: AiTool, override?: string): Promise<{ path: string; outsidePath: boolean } | null> {
  if (override) {
    override=override.replace("{tool}",tool);
    return (await isFile(override)) ? { path: override, outsidePath: false } : null;
  }
  const onPath=await onPathCommand(tool);
  if (onPath) {
    return { path: onPath, outsidePath: false };
  }
  if (tool === "dsh") {
    for (const candidate of dshInstallPaths()) {
      if (await isFile(candidate)) {
        return { path: candidate, outsidePath: true };
      }
    }
  }
  return null;
}

/** 工具的版本：跑一次 --version（-V），取输出里的版本号；不行就是 null */
export async function toolVersion(tool: AiTool, command: string, cwd: string): Promise<string | null> {
  try {
    const output = await runStreaming(command, RUNNERS[tool].versionArgs, { cwd, signal: AbortSignal.timeout(VERSION_TIMEOUT_MS) });
    const text = `${output.stdout}\n${output.stderr}`;
    return /\d+\.\d+\.\d+[\w.+-]*/.exec(text)?.[0] ?? (output.stdout.trim().split("\n")[0] || null);
  } catch {
    return null;
  }
}

/** AI-03 探测失败时，只沿用同一命令、同一已知版本的上次清单。 */
async function inspectTool(tool: AiTool, cwd: string, override: string | undefined, previous: AiToolStatus[]): Promise<AiToolStatus> {
  const found = await findTool(tool, override);
  if (!found) return {tool, path: null, version: null, outsidePath: false, models: []};
  const [version, models] = await Promise.all([
    toolVersion(tool, found.path, cwd),
    probeModels(tool, found.path, cwd, AbortSignal.timeout(VERSION_TIMEOUT_MS)).catch(() => null),
  ]);
  const cached = previous.find(item => item.tool === tool && item.path === found.path && version && version === item.version);
  return { tool, ...found, version, models: models ?? cached?.models ?? [] };
}

export function findTools(cwd: string, override?: string, previous: AiToolStatus[] = []): Promise<AiToolStatus[]> {
  return Promise.all(AI_TOOLS.map(tool => inspectTool(tool, cwd, override, previous)));
}

/** 先按这一份清单复核，再使用同一份状态中的命令。 */
export function aiCommand(ai: AiModelOptions & {tool: AiTool}, status: AiStatus) {
  if (!supportsAiOptions(ai, status)) throw new AppError("bad_request", "模型或思考强度不可用，请在 AI 助手设置中重新选择");
  const found = status.tools.find(item => item.tool === ai.tool);
  if (!found?.path) throw toolNotFound(ai.tool);
  return {command:found.path, version:found.version};
}

/** 这个工具登记的 MCP 服务的名字（要关掉的）；列不出来就不拉起它：连着能写的 MCP 服务，提示词注入就能借它做事（第 9 节） */
async function registeredServers(run: ToolRun, cwd: string): Promise<string[]> {
  const runner = RUNNERS[run.tool];
  if (!runner.listServersArgs || !runner.serverNames) {
    return [];
  }
  const signal = AbortSignal.any([run.signal, AbortSignal.timeout(VERSION_TIMEOUT_MS)]);
  const output = await runStreaming(run.command, runner.listServersArgs, { cwd, signal });
  const names = output.exitCode === 0 ? runner.serverNames(output.stdout) : null;
  if (!names) {
    const reason = tail(output.stderr, 3);
    throw new AppError("ai_error", `列不出 ${AI_TOOL_INFO[run.tool].name} 登记的 MCP 服务，没法关掉它们，所以没有提问${reason ? `：${reason}` : ""}`);
  }
  return names;
}

export interface ToolRun extends AiModelOptions {
  tool: AiTool;
  /** 找到的命令（findTool 的结果） */
  command: string;
  prompt: string;
  /** 让工具联网：网页搜索、抓取（「测试」以外都是，A-1） */
  web: boolean;
  /** 问答时接的知识库（应用自带的 MCP 服务，参数里已经带上 --vault、--read-only，A-1） */
  mcp?: McpServer;
  /** 应用数据目录：这次的临时目录建在它的 tmp/ 下面 */
  dataDir: string;
  /** 置位时结束工具的进程树（停止，A-2） */
  signal: AbortSignal;
  /** 新增的文字（逐字给的工具才有，Claude Code） */
  onDelta?: (text: string) => void;
  /** 正在做什么变了：开始查知识库、读文章、搜索、打开网页，做完了回到思考（A-2） */
  onActivity?: (activity: AiActivity) => void;
  /** 拉起后多久没有输出算失败（默认 NO_OUTPUT_MS，测试用） */
  noOutputMs?: number;
  logger?: Logger;
}

export interface ToolRunResult {
  text: string;
  usage: AiUsage | null;
  model?: string;
  /** 用户中途停止的：text 是已经收到的部分 */
  stopped: boolean;
}

/**
 * 拉起一次 AI 工具（docs/architecture.md 7.1 节）：经 jobs/process.ts（execa，不经过 shell），提示词从标准输入给；
 * 工作目录是数据目录下新建的空临时目录，用完删掉；环境变量继承应用的。逐行交给这个工具的 runner 翻成统一的事件。
 * 停止时结束进程树，返回已经收到的文字；找不到命令报 command_not_found；工具报错、退出码不是 0、拉起后
 * 一直没有输出报 ai_error（带工具自己说的原因或错误输出的最后几行）。
 */
export async function runTool(run: ToolRun): Promise<ToolRunResult> {
  const runner = RUNNERS[run.tool];
  const { name } = AI_TOOL_INFO[run.tool];
  const tmp = path.join(run.dataDir, "tmp");
  await fs.mkdir(tmp, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(tmp, "ai-"));
  const cwd = path.join(scratch, "work");
  await fs.mkdir(cwd);
  if (runner.files) {
    for (const [file, content] of Object.entries(runner.files(run.web, scratch, run.mcp, run))) {
      await fs.writeFile(path.join(scratch, file), content);
    }
  }
  const parse = runner.parser();
  /** 收到的：逐字给的文字、用量、全文、工具报的错（在逐行的回调里改） */
  const got: { text: string; usage: AiUsage | null; done: { text: string; model?: string } | null; failure: string | null } = {
    text: "",
    usage: null,
    done: null,
    failure: null,
  };
  // 停止和「一直没有输出」都要结束它：用同一个信号，靠 silent 分开
  const kill = new AbortController();
  const noOutputMs = run.noOutputMs ?? NO_OUTPUT_MS;
  let silent = false;
  const timer = setTimeout(() => {
    silent = true;
    kill.abort();
  }, noOutputMs);
  const onStop = () => kill.abort();
  run.signal.addEventListener("abort", onStop, { once: true });
  if (run.signal.aborted) {
    kill.abort();
  }
  let doneTimer: NodeJS.Timeout | undefined;
  const answered = (): ToolRunResult | null => {
    const answer = got.done;
    return answer?.text.trim() ? { text: answer.text, usage: got.usage, ...(answer.model ? { model: answer.model } : {}), stopped: false } : null;
  };
  try {
    const servers = await registeredServers(run, cwd);
    const output = await runStreaming(run.command, runner.args(run.web, scratch, servers, run.mcp, run), {
      cwd,
      signal: kill.signal,
      input: run.prompt,
      onLine: (stream, line) => {
        clearTimeout(timer);
        // 停止以后到的不要了：留下的是按停止那一刻已经显示出来的
        if (stream !== "stdout" || run.signal.aborted) {
          return;
        }
        for (const event of parse(line)) {
          if (event.type === "delta") {
            got.text += event.text;
            run.onDelta?.(event.text);
          } else if (event.type === "activity") {
            run.onActivity?.(event.activity);
          } else if (event.type === "usage") {
            got.usage = event.usage;
          } else if (event.type === "done") {
            got.done = event;
            doneTimer ??= setTimeout(() => kill.abort(), DONE_GRACE_MS);
          } else {
            got.failure = event.message;
          }
        }
      },
    });
    const answer = answered();
    if (answer) {
      return answer;
    }
    if (got.failure) {
      throw new AppError("ai_error", `${name} 出错：${got.failure}`);
    }
    if (output.exitCode !== 0) {
      const stderr = tail(output.stderr, 5);
      throw new AppError("ai_error", `${name} 出错了（退出码 ${output.exitCode}）${stderr ? `：${stderr}` : ""}`);
    }
    throw new AppError("ai_error", `${name} 没有给出回答`);
  } catch (error) {
    if (isAppError(error) && error.code === "cancelled") {
      // 回答已经给全了，只是进程没退（自己结束的、这时候点的停止）：照样算答完
      const answer = answered();
      if (answer) {
        return answer;
      }
      if (silent) {
        throw new AppError("ai_error", `${name} 拉起后 ${Math.round(noOutputMs / 1000)} 秒都没有任何输出，已经结束它`);
      }
      return { text: got.text, usage: got.usage, stopped: true };
    }
    if (isAppError(error) && error.code === "command_not_found") {
      throw toolNotFound(run.tool);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    clearTimeout(doneTimer);
    run.signal.removeEventListener("abort", onStop);
    // Windows 上刚结束的进程可能还占着目录一会儿：重试几次，删不掉记一条日志
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error: unknown) => {
      run.logger?.warn(`删不掉 AI 用的临时目录：${scratch}`, error);
    });
  }
}
