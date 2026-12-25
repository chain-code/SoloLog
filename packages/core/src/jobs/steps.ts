import { AppError } from "../contract/errors.ts";

/** RUN-01。同一操作只能有一个在途步骤。取消后等步骤真正退出再释放，避免复用尚未核实的目标。 */
export function createStepJobs() {
  const active = new Map<string, AbortController>();
  return {
    async run<T>(key: string, work: (signal: AbortSignal) => Promise<T>) {
      if (active.has(key)) throw new AppError("busy", "请等待当前操作完成");
      const controller = new AbortController();
      active.set(key, controller);
      try {
        return await work(controller.signal);
      } finally {
        active.delete(key);
      }
    },
    cancel(key: string) {
      active.get(key)?.abort();
    },
    reset() {
      for (const task of active.values()) task.abort();
    },
  };
}
