import { randomBytes } from "node:crypto";
import path from "node:path";
import dayjs from "dayjs";
import { AppError, errorMessage, isAppError } from "../contract/errors.ts";
import {
  JOB_NAMES,
  JOB_STAGES,
  type Job,
  type JobKind,
  type JobLogEvent,
  type JobLogLevel,
  type JobLogLine,
  type JobPath,
  type JobResult,
  type JobState,
  type JobStatus,
} from "../contract/jobs.ts";
import { type CommandOutput, formatCommand, runStreaming, tail, UNKILLABLE_GRACE_MS } from "./process.ts";

import { credential } from "../util/credential.ts";
export { credential };
export function safeJobText(text: string) {
  return credential(text) ? "检测到可能含凭据的内容，已隐藏" : text;
}

/** 每个任务最多留的日志行数（J-3） */
export const MAX_LOG_LINES = 600;
/** 日志攒这么久推一次，免得一行一个事件 */
const LOG_FLUSH_MS = 50;

export interface RunCommandOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  /** 日志里 `$ ` 后面显示的命令；不给就按程序和参数拼 */
  display?: string;
  /** 退出码不是 0 时不抛出，交给调用方判断 */
  allowFailure?: boolean;
  /** 标准输出不进日志（输出是给程序读的，比如 hugo list all 的 CSV）；错误输出照记 */
  quietStdout?: boolean;
  /** 标准错误里用回车刷新的进度也实时进日志 */
  stderrProgress?: boolean;
  /** 取消时能不能中途结束，默认能；写 .git/index 的步骤传 false，跑完再在下一个阶段停（docs/architecture.md 5.2 节） */
  killable?: boolean;
}

/** 任务函数拿到的上下文（docs/architecture.md 5.1 节） */
export interface JobContext {
  readonly id: string;
  readonly signal: AbortSignal;
  log(level: JobLogLevel, text: string): void;
  /** 进入一个阶段（点亮阶段条）；已经取消时抛出 cancelled */
  stage(name: string): void;
  /** 这个阶段不用做（比如没有要提交的）：阶段条上标成跳过，不算已经完成 */
  skip(name: string): void;
  /** 补充结果（提交信息、冲突文件、私有检查） */
  result(patch: Partial<JobResult>): void;
  /** 已经取消时抛出 cancelled；耗时的循环里调 */
  checkCancelled(): void;
  /** 跑一条命令：先记一行 `$ 命令`，再逐行记输出（J-3）；退出码不是 0 时抛出，消息里带命令和它的错误输出 */
  run(program: string, args: readonly string[], options: RunCommandOptions): Promise<CommandOutput>;
}

/** 任务函数的结果；失败也可以直接抛出 */
export interface JobOutcome {
  status: "success" | "conflict" | "failed";
  message: string;
}

export interface JobSpec {
  kind: JobKind;
  /** 要占用的资源（J-2）：repoResource() 算出的仓库，或者自己一个名字 */
  resources: string[];
  paths: JobPath[];
  run(context: JobContext): Promise<JobOutcome>;
}

export interface RunnerHooks {
  onState(state: JobState): void;
  onLog(event: JobLogEvent): void;
}

interface JobRecord {
  job: Job;
  controller: AbortController;
  resources: string[];
  pending: JobLogLine[];
  seq: number;
  done: Promise<void>;
  /** 取消是在要进入这一步时发现的（当前这一步已经做完）：取消的消息用 */
  stoppedBefore: string | null;
}

/** 占用一个仓库的资源名（J-2）：同一个目录算同一个资源，Windows、macOS 上不分大小写 */
export function repoResource(dir: string): string {
  const resolved = path.resolve(dir);
  return `repo:${process.platform === "linux" ? resolved : resolved.toLowerCase()}`;
}

/** 命令失败的消息（P-1）：命令和它的错误输出（没有就用标准输出）的最后几行 */
export function commandFailed(command: string, output: CommandOutput): AppError {
  const details = tail(output.stderr, 8) || tail(output.stdout, 8);
  return new AppError("internal", details ? `${command} 执行失败：${details}` : `${command} 执行失败（退出码 ${output.exitCode}）`);
}

function snapshot(job: Job): JobState {
  return {
    id: job.id,
    kind: job.kind,
    stages: [...job.stages],
    stage: job.stage,
    skipped: [...job.skipped],
    status: job.status,
    startedAt: job.startedAt,
    updatedAt: job.updatedAt,
    message: job.message,
    result: structuredClone(job.result),
    paths: job.paths.map((item) => ({ ...item })),
  };
}

/**
 * 取消后的消息（J-4）：停在哪一步、哪些已经做完（不会撤销）。stoppedBefore 是要进入却没进的那一步：
 * 这时当前这一步已经做完了（不中途结束的步骤跑完以后，在进入下一步时停下）。
 */
function cancelMessage(job: Job, stoppedBefore: string | null): string {
  if (!job.stage) {
    return "已取消，还没开始执行";
  }
  const index = Math.max(0, job.stages.indexOf(job.stage));
  const done = job.stages.slice(0, stoppedBefore ? index + 1 : index).filter((stage) => !job.skipped.includes(stage));
  const where = stoppedBefore ? `停在 ${stoppedBefore} 之前` : `停在 ${job.stage} 这一步`;
  return done.length > 0 ? `已取消：${where}。已经完成的 ${done.join("、")} 不会撤销` : `已取消：${where}`;
}

const FINAL_LEVEL: Record<Exclude<JobStatus, "running">, JobLogLevel> = {
  success: "success",
  failed: "error",
  conflict: "error",
  cancelled: "info",
};

/**
 * 任务运行器（J-1～J-5，docs/architecture.md 5.1 节）：登记任务、记阶段和日志、按资源互斥、取消，每种只留最近一次。
 * 每种任务写成一个函数（JobSpec.run），运行器负责状态、事件和出错时的收尾。
 */
export class JobRunner {
  private readonly records = new Map<string, JobRecord>();
  /** 资源 → 占用它的任务 ID */
  private readonly holders = new Map<string, string>();
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly hooks: RunnerHooks;

  constructor(hooks: RunnerHooks) {
    this.hooks = hooks;
  }

  /** 开始一个任务；要占用的资源正被别的任务用着时报 busy（details.jobId 是那个任务） */
  start(spec: JobSpec): JobState {
    const resources = [...new Set(spec.resources)];
    for (const resource of resources) {
      const holder = this.records.get(this.holders.get(resource) ?? "");
      if (holder && holder.job.status === "running") {
        throw new AppError("busy", `${JOB_NAMES[holder.job.kind]}任务正在执行`, { jobId: holder.job.id, kind: holder.job.kind });
      }
    }
    const now = Date.now();
    const job: Job = {
      id: `${spec.kind}-${dayjs(now).format("YYYYMMDDHHmmss")}-${randomBytes(3).toString("hex")}`,
      kind: spec.kind,
      stages: [...JOB_STAGES[spec.kind]],
      stage: null,
      skipped: [],
      status: "running",
      startedAt: now,
      updatedAt: now,
      message: null,
      result: {},
      paths: spec.paths.map((item) => ({ ...item })),
      logs: [],
    };
    const record: JobRecord = { job, controller: new AbortController(), resources, pending: [], seq: 0, done: Promise.resolve(), stoppedBefore: null };
    this.records.set(job.id, record);
    for (const resource of resources) {
      this.holders.set(resource, job.id);
    }
    this.prune();
    this.emitState(record);
    const initial = snapshot(job);
    record.done = this.execute(record, spec);
    return initial;
  }

  get(id: string): Job {
    const record = this.records.get(id);
    if (!record) {
      throw new AppError("not_found", "没有这个任务，可能已经被清掉了");
    }
    return { ...snapshot(record.job), logs: record.job.logs.map((line) => ({ ...line })) };
  }

  /** 每种任务最近的一次（J-5：最近一次失败时工具栏显示「异常」，点它打开那个任务） */
  last(): JobState[] {
    const latest = new Map<JobKind, JobRecord>();
    for (const record of this.records.values()) {
      const current = latest.get(record.job.kind);
      if (!current || record.job.startedAt >= current.job.startedAt) {
        latest.set(record.job.kind, record);
      }
    }
    return [...latest.values()].map((record) => snapshot(record.job));
  }

  /** J-4：结束正在执行的命令（连同子进程），任务记「已取消」 */
  cancel(id: string): void {
    const record = this.records.get(id);
    if (!record) {
      throw new AppError("not_found", "没有这个任务，可能已经被清掉了");
    }
    if (record.job.status === "running" && !record.controller.signal.aborted) {
      this.log(record, "info", "正在取消…");
      record.controller.abort();
    }
  }

  /** 往一个任务的日志里补一行（任务结束后的操作，比如删掉私有检查找到的旧文件） */
  appendLog(id: string, level: JobLogLevel, text: string): void {
    const record = this.records.get(id);
    if (record) {
      this.log(record, level, text);
    }
  }

  /** 取消全部运行中的任务，等它们收尾（最多等 timeoutMs）；退出应用时用 */
  /**
   * 退出应用时取消全部运行中的任务，等它们停下：写 .git/index 的步骤要让它跑完（最多等到强行结束的时候），
   * 不然应用退出时它会被结束掉（Windows 上子进程跟着应用一起结束），留下 index.lock。
   */
  async cancelAll(timeoutMs = UNKILLABLE_GRACE_MS + 5000): Promise<void> {
    const running = [...this.records.values()].filter((record) => record.job.status === "running");
    running.forEach((record) => this.cancel(record.job.id));
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(running.map((record) => record.done)),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
  }

  private async execute(record: JobRecord, spec: JobSpec): Promise<void> {
    let status: Exclude<JobStatus, "running">;
    let message: string;
    try {
      const outcome = await spec.run(this.contextFor(record));
      status = outcome.status;
      message = outcome.message;
    } catch (error) {
      if (record.controller.signal.aborted || (isAppError(error) && error.code === "cancelled")) {
        status = "cancelled";
        message = cancelMessage(record.job, record.stoppedBefore);
      } else {
        status = "failed";
        message = errorMessage(error, "任务失败");
      }
    }
    this.log(record, FINAL_LEVEL[status], message);
    record.job.status = status;
    record.job.message = safeJobText(message);
    record.job.updatedAt = Date.now();
    for (const resource of record.resources) {
      if (this.holders.get(resource) === record.job.id) {
        this.holders.delete(resource);
      }
    }
    this.emitState(record);
  }

  private contextFor(record: JobRecord): JobContext {
    const signal = record.controller.signal;
    const checkCancelled = () => {
      if (signal.aborted) {
        throw new AppError("cancelled", "已取消");
      }
    };
    const touch = () => {
      record.job.updatedAt = Date.now();
      this.emitState(record);
    };
    return {
      id: record.job.id,
      signal,
      log: (level, text) => this.log(record, level, text),
      stage: (name) => {
        if (signal.aborted) {
          // 在进入下一步时停下：当前这一步已经做完了
          record.stoppedBefore = name;
        }
        checkCancelled();
        record.job.stage = name;
        touch();
      },
      skip: (name) => {
        if (!record.job.skipped.includes(name)) {
          record.job.skipped.push(name);
          touch();
        }
      },
      result: (patch) => {
        record.job.result = { ...record.job.result, ...structuredClone(patch) };
        touch();
      },
      checkCancelled,
      run: async (program, args, options) => {
        const display = options.display ?? formatCommand(program, args);
        this.log(record, "command", `$ ${display}`);
        const output = await runStreaming(program, args, {
          cwd: options.cwd,
          stderrProgress: options.stderrProgress,
          ...(options.env ? { env: options.env } : {}),
          signal,
          ...(options.killable === false
            ? {
                killable: false,
                onForceKill: () =>
                  this.log(
                    record,
                    "warn",
                    `${display} 取消后 ${UNKILLABLE_GRACE_MS / 1000} 秒还没结束，已强行结束。之后 git 要是提示 .git/index.lock 已存在，确认没有别的 git 在运行，再删掉这个文件`,
                  ),
              }
            : {}),
          onLine: (stream, line) => {
            if (!(stream === "stdout" && options.quietStdout)) {
              this.log(record, stream, line);
            }
          },
        });
        if (output.exitCode !== 0 && !options.allowFailure) {
          throw commandFailed(display, output);
        }
        return output;
      },
    };
  }

  /** 记日志：多行的拆开，空行不记；超过 600 行丢掉最早的 */
  private log(record: JobRecord, level: JobLogLevel, text: string): void {
    for (const piece of text.split(/\r?\n/)) {
      if (!piece.trim()) {
        continue;
      }
      record.seq += 1;
      const line: JobLogLine = { seq: record.seq, time: Date.now(), level, text: safeJobText(piece) };
      record.job.logs.push(line);
      record.pending.push(line);
    }
    if (record.job.logs.length > MAX_LOG_LINES) {
      record.job.logs.splice(0, record.job.logs.length - MAX_LOG_LINES);
    }
    if (record.pending.length > MAX_LOG_LINES) {
      record.pending.splice(0, record.pending.length - MAX_LOG_LINES);
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.records.forEach((item) => this.flush(item));
      }, LOG_FLUSH_MS);
      this.flushTimer.unref?.();
    }
  }

  private flush(record: JobRecord): void {
    if (record.pending.length > 0) {
      this.hooks.onLog({ id: record.job.id, lines: record.pending.splice(0) });
    }
  }

  /** 推状态前先把攒着的日志推掉，界面收到的顺序和发生的顺序一致 */
  private emitState(record: JobRecord): void {
    this.flush(record);
    this.hooks.onState(snapshot(record.job));
  }

  /** 每种只留最近一次（J-5）：同一种里更早的、已经结束的删掉；运行中的不删 */
  private prune(): void {
    const latest = new Set(this.last().map((state) => state.id));
    for (const [id, record] of this.records) {
      if (!latest.has(id) && record.job.status !== "running") {
        this.records.delete(id);
      }
    }
  }
}
