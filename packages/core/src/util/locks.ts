import path from "node:path";
import pLimit, { type LimitFunction } from "p-limit";

/** 比较路径用的键：Windows、macOS 上不分大小写 */
export function pathKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === "linux" ? resolved : resolved.toLowerCase();
}

/**
 * 按键排队：同一个键的任务一个接一个跑，不同键的互不影响。
 * 每个键一个 p-limit(1)，空闲了就丢掉。
 */
export class KeyedLock {
  readonly #limits = new Map<string, LimitFunction>();

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    let limit = this.#limits.get(key);
    if (!limit) {
      limit = pLimit(1);
      this.#limits.set(key, limit);
    }
    try {
      return await limit(task);
    } finally {
      if (limit.activeCount === 0 && limit.pendingCount === 0 && this.#limits.get(key) === limit) {
        this.#limits.delete(key);
      }
    }
  }
}
