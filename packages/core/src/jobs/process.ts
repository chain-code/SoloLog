import path from "node:path";
import { execa } from "execa";
import { parseArgsStringToArgv } from "string-argv";
import which from "which";
import { AppError } from "../contract/errors.ts";
import { isFile } from "../util/fsx.ts";

export interface CommandResult {
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  signal?: AbortSignal;
  /** 超过这么久就结束它（连同它拉起的子进程），毫秒 */
  timeoutMs?: number;
  /** 开始结束它以后最多再等多久（默认 ABANDON_AFTER_KILL_MS，测试用） */
  abandonMs?: number;
}

/** 结束命令时先礼后兵：macOS 上先发 SIGTERM（git 这类程序会自己清掉锁文件），过这么久还没退出再强行结束 */
const FORCE_KILL_AFTER_MS = 3000;

/**
 * 结束命令的方式（J-4，docs/architecture.md 5.2 节），交给 execa：killDescendants 连同它拉起的子进程一起结束
 * （Windows 上是 taskkill /T /F，没有信号；macOS 上是整个进程组，先 SIGTERM，3 秒后还在就强行结束）。
 */
const KILL_OPTIONS = { killDescendants: true, killSignal: "SIGTERM", forceKillAfterDelay: FORCE_KILL_AFTER_MS } as const;

/**
 * 开始结束命令（取消、超时）以后，最多再等它这么久。Windows 上 git 钩子、脚本里拉起的程序（MSYS2 的 sleep 这类）
 * 会脱离命令的进程树，taskkill /T 够不着它；它一直占着输出管道，命令就一直不算结束（M3 复核发现的）。
 * 过了就不等了：关掉我们这头的管道，按结束处理。
 */
export const ABANDON_AFTER_KILL_MS = FORCE_KILL_AFTER_MS + 2000;

interface Abandonable<T> extends PromiseLike<T> {
  stdout?: { destroy(): void } | null;
  stderr?: { destroy(): void } | null;
}

/** 等命令结束；killStarted 置位以后最多再等 abandonMs，过了就关掉输出管道、不再等它，返回 null */
async function waitOrAbandon<T>(subprocess: Abandonable<T>, killStarted: AbortSignal | undefined, abandonMs: number): Promise<T | null> {
  if (!killStarted) {
    return subprocess;
  }
  let timer: NodeJS.Timeout | undefined;
  let start = () => undefined as void;
  const abandoned = new Promise<null>((resolve) => {
    start = () => {
      timer = setTimeout(() => resolve(null), abandonMs);
    };
  });
  if (killStarted.aborted) {
    start();
  } else {
    killStarted.addEventListener("abort", start, { once: true });
  }
  try {
    const outcome = await Promise.race([subprocess, abandoned]);
    if (outcome === null) {
      subprocess.stdout?.destroy();
      subprocess.stderr?.destroy();
    }
    return outcome;
  } finally {
    clearTimeout(timer);
    killStarted.removeEventListener("abort", start);
  }
}

/**
 * P-7：macOS 上从访达、程序坞启动的应用拿不到终端里的 PATH。应用启动时已经用 fix-path 从登录 shell 取过一次，
 * 执行命令时再在后面补上这几个常见的位置兜底。
 */
export const MAC_EXTRA_PATHS = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin", "/usr/bin", "/bin"];

/** 在 PATH 后面补上 MAC_EXTRA_PATHS 里还没有的；只在 macOS 上补 */
export function withExtraPaths(current: string | undefined, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform !== "darwin") {
    return current;
  }
  const entries = (current ?? "").split(":").filter(Boolean);
  for (const extra of MAC_EXTRA_PATHS) {
    if (!entries.includes(extra)) {
      entries.push(extra);
    }
  }
  return entries.join(":");
}

/** 拉起命令用的环境变量：继承应用的，macOS 上补 PATH（P-7），再加上 extra */
export function commandEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
  if (process.platform === "darwin") {
    env.PATH = withExtraPaths(env.PATH);
  }
  return env;
}

/** P-7 的报错：写明是哪个命令 */
export function commandNotFound(program: string, platform: NodeJS.Platform = process.platform): AppError {
  const message =
    platform === "darwin"
      ? `未找到命令 ${program}。请确认已安装，并确保桌面应用可访问该命令（已自动尝试 /opt/homebrew/bin 与 /usr/local/bin）`
      : `未找到命令 ${program}。请确认已安装并在 PATH 中可用`;
  return new AppError("command_not_found", message, { command: program });
}

/** 设置里的命令行字符串按空格切开（支持引号），交给 string-argv（docs/architecture.md 5.2 节） */
export function splitCommandLine(commandLine: string): string[] {
  return parseArgsStringToArgv(commandLine.trim());
}

/** 日志里显示的命令：带空格、引号的参数加上引号 */
export function formatCommand(program: string, args: readonly string[]): string {
  return [program, ...args].map((part) => (part === "" || /[\s"']/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

/**
 * 找程序（P-7）：带路径的看文件在不在（相对路径按命令执行的目录算），不带的按 PATH 找
 * （交给 which，Windows 上会补 .exe、.cmd；macOS 上用补过的 PATH）。
 * 先找好再拉起：Windows 上找不到时 execa 会退到 cmd，报的是本地化的文字，认不出「找不到」。
 */
export async function resolveProgram(program: string, env: NodeJS.ProcessEnv = commandEnv(), cwd?: string): Promise<string | null> {
  if (program.includes("/") || program.includes("\\")) {
    const file = cwd ? path.resolve(cwd, program) : program;
    return (await isFile(file)) ? file : null;
  }
  return which(program, { nothrow: true, ...(process.platform === "darwin" && env.PATH ? { path: env.PATH } : {}) });
}

/**
 * 拉起设置里的一条命令（不经过 shell），extraArgs 加在最后；交给 execa。图片的上传命令（C-3）用它。
 * 找不到程序时报 command_not_found；超时、取消时连同子进程一起结束；退出码不是 0 时报 internal，带上错误输出的最后几行。
 */
export async function runCommandLine(commandLine: string, extraArgs: string[], options: RunOptions = {}): Promise<CommandResult> {
  const [program, ...args] = splitCommandLine(commandLine);
  if (!program) {
    throw new AppError("bad_request", "命令是空的");
  }
  const env = commandEnv();
  const resolved = await resolveProgram(program, env, options.cwd);
  if (!resolved) {
    throw commandNotFound(program);
  }
  // 超时、取消都会开始结束它：从那时起最多再等 ABANDON_AFTER_KILL_MS
  const killStarted = new AbortController();
  const timer = options.timeoutMs ? setTimeout(() => killStarted.abort(), options.timeoutMs) : undefined;
  const onCancel = () => killStarted.abort();
  options.signal?.addEventListener("abort", onCancel, { once: true });
  try {
    const subprocess = execa(resolved, [...args, ...extraArgs], {
      cwd: options.cwd,
      env,
      extendEnv: false,
      cancelSignal: options.signal,
      timeout: options.timeoutMs,
      ...KILL_OPTIONS,
      windowsHide: true,
      stripFinalNewline: true,
    });
    const result = await waitOrAbandon(subprocess, killStarted.signal, options.abandonMs ?? ABANDON_AFTER_KILL_MS);
    if (result === null) {
      throw options.signal?.aborted ? new AppError("cancelled", "已取消") : new AppError("internal", `命令「${program}」运行超时`);
    }
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    throw toAppError(error, program);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onCancel);
  }
}

function toAppError(error: unknown, program: string): AppError {
  const failure = error as { code?: string; isCanceled?: boolean; timedOut?: boolean; stderr?: unknown; exitCode?: number };
  if (failure.code === "ENOENT") {
    return commandNotFound(program);
  }
  if (failure.isCanceled) {
    return new AppError("cancelled", "已取消");
  }
  if (failure.timedOut) {
    return new AppError("internal", `命令「${program}」运行超时`);
  }
  const stderr = typeof failure.stderr === "string" ? tail(failure.stderr, 5) : "";
  const exit = typeof failure.exitCode === "number" ? `（退出码 ${failure.exitCode}）` : "";
  return new AppError("internal", `命令「${program}」运行失败${exit}${stderr ? `：${stderr}` : ""}`);
}

/** 最后几行（去掉空行） */
export function tail(text: string, lines: number): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-lines)
    .join("\n");
}

export interface StreamOptions {
  cwd: string;
  /** 完整的环境变量（commandEnv() 的结果）；不给就用 commandEnv() */
  env?: NodeJS.ProcessEnv;
  /** 置位后结束命令连同它的子进程（J-4） */
  signal?: AbortSignal;
  /**
   * 取消时能不能中途结束它，默认能。写 .git/index 的步骤（git add、commit、merge）传 false：
   * 中途结束会留下 index.lock，之后每次上传都失败；这些步骤跑完再在下一个阶段停下，应用退出时也不跟着结束它。
   * 取消后过了 graceMs（默认 UNKILLABLE_GRACE_MS）还没跑完（比如提交钩子卡住了），才强行结束，先调 onForceKill。
   */
  killable?: boolean;
  graceMs?: number;
  onForceKill?: () => void;
  /** 开始结束它以后最多再等多久（默认 ABANDON_AFTER_KILL_MS，测试用） */
  abandonMs?: number;
  /** 每一行输出（已去掉 \r，空行不报） */
  onLine?: (stream: "stdout" | "stderr", line: string) => void;
}

export interface CommandOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** 一行输出里去掉 \r：行尾的去掉；进度条那样用 \r 覆盖的，只留最后一段 */
export function cleanLine(line: string): string {
  return (line.replace(/\r+$/, "").split("\r").pop() ?? "").trimEnd();
}

/** 不中途结束的步骤：取消后最多等它这么久 */
export const UNKILLABLE_GRACE_MS = 20_000;

function cancelled(): AppError {
  return new AppError("cancelled", "已取消");
}

/**
 * 任务里跑一条命令（J-3、J-4、P-7，docs/architecture.md 5.2 节）：不经过 shell，
 * 标准输出、错误输出逐行交给 onLine；signal 置位时结束它连同子进程（killable 为假时不中途结束）。
 * 退出码不是 0 不算异常，由调用方判断；找不到程序报 command_not_found，取消了报 cancelled。
 */
export async function runStreaming(program: string, args: readonly string[], options: StreamOptions): Promise<CommandOutput> {
  if (options.signal?.aborted) {
    throw cancelled();
  }
  const env = options.env ?? commandEnv();
  const resolved = await resolveProgram(program, env, options.cwd);
  if (!resolved) {
    throw commandNotFound(program);
  }
  if (options.signal?.aborted) {
    throw cancelled();
  }
  const report = (stream: "stdout" | "stderr") =>
    function* (line: unknown) {
      const text = cleanLine(String(line));
      if (text) {
        options.onLine?.(stream, text);
      }
      yield line;
    };
  const killable = options.killable ?? true;
  // 不中途结束的步骤：取消后先等它自己跑完，等太久才结束它
  const late = new AbortController();
  let lateTimer: NodeJS.Timeout | undefined;
  const startGrace = () => {
    lateTimer = setTimeout(() => {
      options.onForceKill?.();
      late.abort();
    }, options.graceMs ?? UNKILLABLE_GRACE_MS);
  };
  if (!killable) {
    options.signal?.addEventListener("abort", startGrace, { once: true });
  }
  const cancelSignal = killable ? options.signal : late.signal;
  let result;
  try {
    const subprocess = execa(resolved, args, {
      cwd: options.cwd,
      env,
      extendEnv: false,
      reject: false,
      windowsHide: true,
      stdin: "ignore",
      stdout: report("stdout"),
      stderr: report("stderr"),
      stripFinalNewline: true,
      // 应用退出时 execa 默认结束子进程；不中途结束的步骤不让它结束（macOS 上它会自己跑完）。Windows 上子进程
      // 在 Node 的 job object 里，应用一退出照样结束，所以退出时要先等它跑完（JobRunner.cancelAll）
      cleanup: killable,
      ...(cancelSignal ? { cancelSignal, ...KILL_OPTIONS } : {}),
    });
    result = await waitOrAbandon(subprocess, cancelSignal, options.abandonMs ?? ABANDON_AFTER_KILL_MS);
  } finally {
    clearTimeout(lateTimer);
    options.signal?.removeEventListener("abort", startGrace);
  }
  if (result === null || (killable && options.signal?.aborted) || late.signal.aborted) {
    throw cancelled();
  }
  if (result.failed && typeof result.exitCode !== "number") {
    const code = (result as { code?: string }).code;
    if (code === "ENOENT") {
      throw commandNotFound(program);
    }
    throw new AppError("internal", `命令「${program}」没能运行：${result.shortMessage}`);
  }
  return {
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    exitCode: result.exitCode ?? -1,
  };
}
