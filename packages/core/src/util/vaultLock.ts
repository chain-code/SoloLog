import pLimit from "p-limit";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";
import { AppError } from "../contract/errors.ts";
import type { Logger } from "../logger.ts";

/**
 * 进程崩溃、被强行结束（Windows 上 Claude Code 关标准输入 300 毫秒后结束 MCP 的进程树）留下的锁，这么久没更新就算失效；
 * 拿着锁的进程每秒更新一次。写入本身只要几毫秒，留出余量。
 */
const STALE_MS = 4_000;
const UPDATE_MS = 1_000;
/** 锁在别的进程手里时最多等这么久（比失效时间长：崩溃留下的锁等它失效） */
const RETRY_COUNT = 300;
const RETRY_MS = 20;

/**
 * 锁放在哪：按用户的主目录算，同一个用户的应用和外部工具一定找得到同一个位置。不放在系统临时目录——
 * macOS 上从图形界面启动的应用和终端里的 Claude Code 的 TMPDIR 可能不一样，就锁不住了；也不放在数据目录——
 * 开发版、安装版的数据目录不同，MCP 也不写数据目录。按仓库 ID 命名。
 */
export function vaultLockBase(id: string, options: { platform?: NodeJS.Platform; home?: string } = {}): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const p = platform === "win32" ? path.win32 : path.posix;
  const root =
    platform === "win32"
      ? p.join(home, "AppData", "Local", "SoloLog", "locks")
      : platform === "darwin"
        ? p.join(home, "Library", "Caches", "SoloLog", "locks")
        : p.join(home, ".cache", "SoloLog", "locks");
  return p.join(root, id);
}

/**
 * 一个内容仓库的写锁（M-5，docs/architecture.md 3.3 节）：「读、核对版本号、写」要在一个进程里做完，
 * 另一个进程（应用和外部工具同时改同一篇）等它写完再读，看到的是新版本号，报 conflict，不会两边都成功、一边的改动悄悄丢掉。
 * 进程内先排队，再用 proper-lockfile 拿跨进程的锁（建一个目录 <base>.lock）。
 * 锁的目录建不了（只读、被同名文件占着）时记一条日志，退回只在本进程里排队：不能因为锁让保存失败。
 */
export class VaultLock {
  readonly #base: string;
  readonly #logger: Logger;
  readonly #queue = pLimit(1);
  #warned = false;

  constructor(base: string, logger: Logger) {
    this.#base = base;
    this.#logger = logger;
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return this.#queue(() => this.#locked(task, false));
  }

  /** IN-02 多文件操作绝不降级。每次对外可见的写入前复核锁是否仍由当前调用持有。 */
  strict<T>(task: (check: () => void) => Promise<T>): Promise<T> {
    return this.#queue(() => this.#locked(task, true));
  }

  async #acquire(lost: () => void): Promise<(() => Promise<void>) | null> {
    try {
      await fs.mkdir(path.dirname(this.#base), { recursive: true });
      return await lockfile.lock(this.#base, {
        realpath: false,
        stale: STALE_MS,
        update: UPDATE_MS,
        retries: { retries: RETRY_COUNT, factor: 1, minTimeout: RETRY_MS, maxTimeout: RETRY_MS },
        // 默认是抛出去（在定时器里，会让进程崩掉）；这里只记日志，这次写入照常做完
        onCompromised: (error) => {
          lost();
          this.#logger.warn("内容仓库的写锁失效了", error);
        },
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ELOCKED") {
        this.#logger.warn("等不到内容仓库的写锁", error);
        throw new AppError("busy", "另一个程序（SoloLog 或它的 MCP 服务）正在写这个内容仓库，稍后再试");
      }
      if (!this.#warned) {
        this.#warned = true;
        this.#logger.warn(`建不了内容仓库的写锁（${path.dirname(this.#base)}），只在本进程里排队`, error);
      }
      return null;
    }
  }

  async #locked<T>(task: (check: () => void) => Promise<T>, strict: boolean): Promise<T> {
    let lost = false;
    const release = await this.#acquire(() => { lost = true; });
    const check = () => {
      if (strict && (!release || lost)) throw new AppError("busy", "仓库写锁不可用，请稍后重试");
    };
    try {
      check();
      return await task(check);
    } finally {
      await release?.().catch((error: unknown) => this.#logger.warn("放开内容仓库的写锁失败", error));
    }
  }
}
