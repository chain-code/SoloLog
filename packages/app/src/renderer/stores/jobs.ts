import { JOB_NAMES, type Job, type JobKind, type JobLogEvent, type JobState, type PublishApproval, type UploadApproval } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api } from "../api/index.ts";

/** 每个任务最多留的日志行数，和主进程一样（J-3） */
const MAX_LOG_LINES = 600;

/** J-5 工具栏的任务状态 */
export interface JobIndicator {
  text: string;
  tone: "running" | "error";
  /** 点它打开哪个任务的面板 */
  jobId: string;
}

/**
 * 任务（J-1～J-5）：主进程推来的状态（jobs.onState）和日志（jobs.onLog）都收在这里；
 * 任务面板、工具栏的状态都从这里读。和主进程一样，每种只留最近一次。
 */
export const useJobsStore = defineStore("jobs", () => {
  const jobs = ref<Record<string, Job>>({});
  /** 打开着的任务面板：哪一种任务、显示哪一个（null 是还没跑过） */
  const panel = ref<{ kind: JobKind; jobId: string | null } | null>(null);

  /** 新的在前 */
  const all = computed(() => Object.values(jobs.value).sort((a, b) => b.startedAt - a.startedAt));

  function latestOf(kind: JobKind): Job | null {
    return all.value.find((job) => job.kind === kind) ?? null;
  }

  /** J-5：一个任务在跑显示「上传中」这样；几个一起跑显示「处理中」；最近一次失败（含冲突）显示「异常」；都不是就不显示 */
  const indicator = computed<JobIndicator | null>(() => {
    const running = all.value.filter((job) => job.status === "running");
    const [first] = running;
    if (first) {
      return { text: running.length === 1 ? `${JOB_NAMES[first.kind]}中` : "处理中", tone: "running", jobId: first.id };
    }
    const latest = all.value[0];
    if (latest && (latest.status === "failed" || latest.status === "conflict")) {
      return { text: "异常", tone: "error", jobId: latest.id };
    }
    return null;
  });

  function applyState(state: JobState): void {
    const existing = jobs.value[state.id];
    jobs.value[state.id] = { ...state, logs: existing?.logs ?? [] };
    if (!existing) {
      prune(state);
    }
  }

  /** 来了一个新任务：同一种里更早的、已经结束的丢掉（J-5 每种只留最近一次） */
  function prune(latest: JobState): void {
    for (const job of Object.values(jobs.value)) {
      if (job.kind === latest.kind && job.id !== latest.id && job.startedAt <= latest.startedAt && job.status !== "running") {
        delete jobs.value[job.id];
      }
    }
  }

  function applyLog(event: JobLogEvent): void {
    const job = jobs.value[event.id];
    if (!job) {
      void refresh(event.id);
      return;
    }
    const last = job.logs.at(-1)?.seq ?? 0;
    const fresh = event.lines.filter((line) => line.seq > last);
    if (fresh.length > 0) {
      job.logs = [...job.logs, ...fresh].slice(-MAX_LOG_LINES);
    }
  }

  /** 取一个任务的全量（打开面板时：之前的日志只有主进程那里有） */
  async function refresh(id: string): Promise<void> {
    try {
      const full = await api.jobs.get.query({ id });
      const current = jobs.value[id];
      // 取全量的同时可能又推来了新的日志，留下更新的那份
      if (!current || (current.logs.at(-1)?.seq ?? 0) <= (full.logs.at(-1)?.seq ?? 0)) {
        jobs.value[id] = full;
      }
    } catch {
      // 任务已经被清掉了（每种只留最近一次）
    }
  }

  /** 应用启动时：订阅推送，再取一次每种最近的任务（重新加载界面后接着显示） */
  function connect(): () => void {
    const states = api.jobs.onState.subscribe(undefined, { onData: (state) => applyState(state as JobState) });
    const logs = api.jobs.onLog.subscribe(undefined, { onData: (event) => applyLog(event as JobLogEvent) });
    void api.jobs.last.query().then(
      (list) => list.forEach((state) => applyState(state)),
      () => undefined,
    );
    return () => {
      states.unsubscribe();
      logs.unsubscribe();
    };
  }

  /** 打开一种任务的面板：显示它最近的一次；给了 jobId 就显示那一个 */
  function openPanel(kind: JobKind, jobId?: string): void {
    const id = jobId ?? latestOf(kind)?.id ?? null;
    panel.value = { kind, jobId: id };
    if (id) {
      void refresh(id);
    }
  }

  function openJob(id: string): void {
    const job = jobs.value[id];
    if (job) {
      openPanel(job.kind, id);
    }
  }

  /** J-1、J-2：开始一个任务；占用时由调用方按 busy 处理 */
  async function start(kind: JobKind, review?: UploadApproval, publication?: PublishApproval): Promise<JobState> {
    const state = await api.jobs.start.mutate({ kind, review, publication });
    applyState(state);
    if (panel.value?.kind === kind) {
      panel.value = { kind, jobId: state.id };
    }
    return state;
  }

  async function cancel(id: string): Promise<void> {
    await api.jobs.cancel.mutate({ id });
  }

  return { jobs, panel, indicator, connect, openPanel, openJob, start, cancel };
});
