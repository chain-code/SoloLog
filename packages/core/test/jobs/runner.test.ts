import { describe, expect, it } from "vitest";
import { AppError } from "../../src/contract/errors.ts";
import type { JobLogEvent, JobState } from "../../src/contract/jobs.ts";
import { type JobContext, type JobOutcome, JobRunner, MAX_LOG_LINES, repoResource } from "../../src/jobs/runner.ts";

function setup() {
  const states: JobState[] = [];
  const logs: JobLogEvent[] = [];
  const runner = new JobRunner({ onState: (state) => states.push(state), onLog: (event) => logs.push(event) });
  return { runner, states, logs };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function finished(runner: JobRunner, id: string): Promise<ReturnType<JobRunner["get"]>> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const job = runner.get(id);
    if (job.status !== "running") {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("任务没有结束");
}

const spec = (run: (context: JobContext) => Promise<JobOutcome>, resources = ["repo:a"]) => ({
  kind: "upload" as const,
  resources,
  paths: [{ label: "内容仓库", path: "/a" }],
  run,
});

describe("任务运行器（J-1～J-5，docs/architecture.md 5.1 节）", () => {
  it("J-1 阶段、结果、消息依次推给界面；成功时记一行成功日志", async () => {
    const { runner, states } = setup();
    const started = runner.start(
      spec(async (job) => {
        job.stage("pull");
        job.log("info", "第一行\n第二行");
        job.result({ commitMessage: "docs: update" });
        job.stage("push");
        return { status: "success", message: "上传完成" };
      }),
    );
    expect(started).toMatchObject({ kind: "upload", status: "running", stage: null, skipped: [], stages: ["add", "commit", "pull", "push"] });
    expect(started.id).toMatch(/^upload-\d{14}-[0-9a-f]{6}$/);
    const job = await finished(runner, started.id);
    expect(job).toMatchObject({ status: "success", stage: "push", message: "上传完成", result: { commitMessage: "docs: update" } });
    expect(job.logs.map((line) => [line.level, line.text])).toEqual([
      ["info", "第一行"],
      ["info", "第二行"],
      ["success", "上传完成"],
    ]);
    expect(states.map((state) => state.stage)).toContain("pull");
    expect(states.at(-1)?.status).toBe("success");
  });

  it("J-3 日志攒一下再推，推状态之前先把日志推掉；序号连续", async () => {
    const logs: JobLogEvent[] = [];
    const order: string[] = [];
    const tracking = new JobRunner({
      onState: (state) => order.push(`state:${state.status}`),
      onLog: (event) => {
        logs.push(event);
        order.push(`log:${event.lines.length}`);
      },
    });
    const started = tracking.start(
      spec(async (job) => {
        for (let index = 0; index < 5; index += 1) job.log("stdout", `第 ${index} 行`);
        return { status: "success", message: "好了" };
      }),
    );
    await finished(tracking, started.id);
    expect(order.at(-2)).toBe("log:6");
    expect(order.at(-1)).toBe("state:success");
    expect(logs.flatMap((event) => event.lines.map((line) => line.seq))).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("J-2 占用同一个仓库的任务同一时间只跑一个：报 busy，带上那个任务的 ID；结束后可以再开始", async () => {
    const { runner } = setup();
    const gate = deferred();
    const first = runner.start(spec(async () => (await gate.promise, { status: "success", message: "ok" }), ["repo:a", "repo:b"]));
    let busy: unknown;
    try {
      runner.start({ ...spec(async () => ({ status: "success", message: "ok" }), ["repo:b"]), kind: "publish" });
    } catch (error) {
      busy = error;
    }
    expect(busy).toBeInstanceOf(AppError);
    expect(busy).toMatchObject({ code: "busy", message: "上传任务正在执行", details: { jobId: first.id, kind: "upload" } });
    // 不同的仓库可以同时跑
    const other = runner.start(spec(async () => ({ status: "success", message: "ok" }), ["repo:c"]));
    await finished(runner, other.id);
    gate.resolve();
    await finished(runner, first.id);
    const again = runner.start(spec(async () => ({ status: "success", message: "ok" }), ["repo:b"]));
    expect((await finished(runner, again.id)).status).toBe("success");
  });

  it("J-2 同一个目录算同一个仓库（Windows、macOS 不分大小写）", () => {
    const resource = repoResource(process.platform === "win32" ? "C:\\Repo\\Docs" : "/tmp/Repo/Docs");
    expect(resource).toBe(repoResource(process.platform === "win32" ? "c:\\repo\\docs\\" : "/tmp/Repo/Docs/"));
  });

  it("任务函数抛出的错误记成失败，消息是错误的文字", async () => {
    const { runner } = setup();
    const started = runner.start(
      spec(async (job) => {
        job.stage("pull");
        throw new AppError("internal", "git pull 执行失败：网络不通");
      }),
    );
    const job = await finished(runner, started.id);
    expect(job).toMatchObject({ status: "failed", message: "git pull 执行失败：网络不通" });
    expect(job.logs.at(-1)).toMatchObject({ level: "error", text: "git pull 执行失败：网络不通" });
  });

  it("J-4 取消：任务记「已取消」，写明停在哪一步、前面完成的不会撤销", async () => {
    const { runner } = setup();
    const reached = deferred();
    const started = runner.start(
      spec(async (job) => {
        job.stage("pull");
        job.stage("add");
        job.stage("commit");
        job.stage("push");
        reached.resolve();
        await new Promise((_resolve, reject) => job.signal.addEventListener("abort", () => reject(new Error("被中断"))));
        return { status: "success", message: "不会到这里" };
      }),
    );
    await reached.promise;
    runner.cancel(started.id);
    const job = await finished(runner, started.id);
    expect(job.status).toBe("cancelled");
    expect(job.message).toBe("已取消：停在 push 这一步。已经完成的 add、commit、pull 不会撤销");
    expect(job.logs.map((line) => line.text)).toContain("正在取消…");
  });

  it("J-4 取消后再进下一个阶段会停下", async () => {
    const { runner } = setup();
    const gate = deferred();
    let reachedCommit = false;
    const started = runner.start(
      spec(async (job) => {
        job.stage("add");
        await gate.promise;
        job.stage("commit");
        reachedCommit = true;
        return { status: "success", message: "ok" };
      }),
    );
    runner.cancel(started.id);
    gate.resolve();
    const job = await finished(runner, started.id);
    expect(job.status).toBe("cancelled");
    // add 已经做完了（不中途结束的步骤跑完以后），是在进 commit 的时候停下的
    expect(job.message).toBe("已取消：停在 commit 之前。已经完成的 add 不会撤销");
    expect(reachedCommit).toBe(false);
  });

  it("J-1、J-4 跳过的阶段记下来：阶段条上不算完成，取消的消息里也不算「已经完成的」", async () => {
    const { runner } = setup();
    const reached = deferred();
    const started = runner.start(
      spec(async (job) => {
        job.stage("add");
        job.skip("commit");
        job.stage("pull");
        reached.resolve();
        await new Promise((_resolve, reject) => job.signal.addEventListener("abort", () => reject(new Error("中断"))));
        return { status: "success", message: "不会到这里" };
      }),
    );
    await reached.promise;
    expect(runner.get(started.id).skipped).toEqual(["commit"]);
    runner.cancel(started.id);
    const job = await finished(runner, started.id);
    expect(job.message).toBe("已取消：停在 pull 这一步。已经完成的 add 不会撤销");
  });

  it("J-3 每个任务只留最近 600 行日志", async () => {
    const { runner } = setup();
    const started = runner.start(
      spec(async (job) => {
        for (let index = 1; index <= MAX_LOG_LINES + 50; index += 1) job.log("stdout", `行 ${index}`);
        return { status: "success", message: "完成" };
      }),
    );
    const job = await finished(runner, started.id);
    expect(job.logs).toHaveLength(MAX_LOG_LINES);
    expect(job.logs.at(-1)?.text).toBe("完成");
    expect(job.logs[0]?.text).toBe("行 52");
  });

  it("J-5 每种只留最近一次：同一种里更早的、已经结束的删掉，运行中的不删", async () => {
    const { runner } = setup();
    const gate = deferred();
    const running = runner.start(spec(async () => (await gate.promise, { status: "success", message: "ok" }), ["repo:long"]));
    const first = runner.start(spec(async () => ({ status: "failed", message: "第一次" }), ["repo:x"]));
    await finished(runner, first.id);
    const publish = runner.start({ ...spec(async () => ({ status: "success", message: "发布" }), ["repo:p"]), kind: "publish" });
    await finished(runner, publish.id);
    expect(runner.last().map((job) => job.id).sort()).toEqual([first.id, publish.id].sort());
    const second = runner.start(spec(async () => ({ status: "success", message: "第二次" }), ["repo:x"]));
    await finished(runner, second.id);
    expect(runner.last().map((job) => job.id).sort()).toEqual([second.id, publish.id].sort());
    expect(() => runner.get(first.id)).toThrow(expect.objectContaining({ code: "not_found" }));
    // 更早开始、还在跑的那个上传留着，跑完照样能取到
    gate.resolve();
    expect((await finished(runner, running.id)).status).toBe("success");
  });

  it("没有的任务报 not_found", () => {
    const { runner } = setup();
    expect(() => runner.get("upload-x")).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(() => runner.cancel("upload-x")).toThrow(expect.objectContaining({ code: "not_found" }));
  });

  it("J-3 命令先记一行 `$ 命令`，输出逐行记；退出码不是 0 时失败，消息里带命令和错误输出", async () => {
    const { runner } = setup();
    const started = runner.start(
      spec(async (job) => {
        job.stage("pull");
        await job.run(process.execPath, ["-e", "console.log('拉取中'); console.error('fatal: 没有远端'); process.exit(1)"], {
          cwd: process.cwd(),
          display: "git pull",
        });
        return { status: "success", message: "不会到这里" };
      }),
    );
    const job = await finished(runner, started.id);
    expect(job.status).toBe("failed");
    expect(job.message).toBe("git pull 执行失败：fatal: 没有远端");
    expect(job.logs.map((line) => [line.level, line.text])).toEqual(
      expect.arrayContaining([
        ["command", "$ git pull"],
        ["stdout", "拉取中"],
        ["stderr", "fatal: 没有远端"],
      ]),
    );
  });

  it("退出应用时取消全部运行中的任务", async () => {
    const { runner } = setup();
    const started = runner.start(
      spec(async (job) => {
        await new Promise((_resolve, reject) => job.signal.addEventListener("abort", () => reject(new Error("中断"))));
        return { status: "success", message: "不会到这里" };
      }),
    );
    await runner.cancelAll();
    expect(runner.get(started.id).status).toBe("cancelled");
  });

  it("J-4 退出应用时，写 .git/index 这类不能中途结束的步骤要等它跑完再退（Windows 上应用一退出子进程跟着结束）", async () => {
    const { runner } = setup();
    const script = "console.log('开始了'); setTimeout(() => console.log('跑完了'), 800)";
    const started = runner.start(
      spec(async (job) => {
        job.stage("add");
        await job.run(process.execPath, ["-e", script], { cwd: process.cwd(), killable: false });
        job.stage("commit");
        return { status: "success", message: "不会到这里" };
      }),
    );
    // 等命令真的跑起来再退出
    while (!runner.get(started.id).logs.some((line) => line.text === "开始了")) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await runner.cancelAll();
    const job = runner.get(started.id);
    expect(job.status).toBe("cancelled");
    expect(job.message).toBe("已取消：停在 commit 之前。已经完成的 add 不会撤销");
    expect(job.logs.map((line) => line.text)).toContain("跑完了");
  });
});
