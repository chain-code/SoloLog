import type { Job, JobKind } from "../src/contract/jobs.ts";
import { type JobContext, type JobOutcome, JobRunner } from "../src/jobs/runner.ts";

/** 用真的任务运行器跑一个任务函数，等它结束，返回任务全量（状态、结果、日志） */
export async function runJob(kind: JobKind, run: (context: JobContext) => Promise<JobOutcome>): Promise<Job> {
  const runner = new JobRunner({ onState: () => undefined, onLog: () => undefined });
  const started = runner.start({ kind, resources: [], paths: [], run });
  for (;;) {
    const job = runner.get(started.id);
    if (job.status !== "running") {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** 日志里的全部文字 */
export function logText(job: Job): string[] {
  return job.logs.map((line) => line.text);
}
