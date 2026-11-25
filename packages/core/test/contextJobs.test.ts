import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { JobState } from "../src/contract/jobs.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { makeRepoPair } from "./gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function newCore() {
  return createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger, legacyFile: "missing.json" });
}

async function finished(core: Awaited<ReturnType<typeof newCore>>, id: string) {
  for (;;) {
    const job = core.jobs.get(id);
    if (job.status !== "running") {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("任务的装配（J-1～J-6）", () => {
  it("C-4 构建命令：不能为空，带 -D 的保存不了", async () => {
    const core = await newCore();
    expect(core.settings.current().buildCommand).toBe("hugo");
    await core.settings.save({ buildCommand: "  hugo --minify  " });
    expect(core.settings.current().buildCommand).toBe("hugo --minify");
    await expect(core.settings.save({ buildCommand: "hugo -D" })).rejects.toMatchObject({
      code: "bad_request",
      details: { field: "buildCommand" },
    });
    expect(core.settings.current().buildCommand).toBe("hugo --minify");
  });

  it("J-1 任务的状态、日志经 core 的事件推出去；面板里显示用到的路径", async () => {
    const core = await newCore();
    const { work } = await makeRepoPair({ "_index.md": "首页\n", "docs/a.md": "a\n" });
    await core.settings.save({ vaultPath: work });
    const states: JobState[] = [];
    let logLines = 0;
    core.events.on("job.state", (state) => states.push(state));
    core.events.on("job.log", (event) => {
      logLines += event.lines.length;
    });
    const started = core.jobs.start("upload");
    expect(started.paths).toEqual([{ label: "内容仓库", path: realpathSync.native(work) }]);
    const job = await finished(core, started.id);
    expect(job.status).toBe("success");
    expect(states.at(-1)?.status).toBe("success");
    expect(logLines).toBe(job.logs.length);
    expect(core.jobs.list().map((item) => item.id)).toEqual([started.id]);
  });

  it("J-2 上传和备份都占用内容仓库：一个在跑时另一个报 busy", async () => {
    const core = await newCore();
    const { work } = await makeRepoPair({ "_index.md": "首页\n", "docs/a.md": "a\n" });
    await core.settings.save({ vaultPath: work, backupRootPath: await tempDir("backups") });
    const upload = core.jobs.start("upload");
    expect(() => core.jobs.start("backup")).toThrow(expect.objectContaining({ code: "busy", message: "上传任务正在执行" }));
    // 发布占用的是 Hugo 工程和部署仓库，可以同时开始（这里没设置，自己失败）
    const publish = core.jobs.start("publish");
    expect((await finished(core, publish.id)).message).toBe("没有设置 Hugo 工程，请先在设置里选择");
    await finished(core, upload.id);
    const backup = core.jobs.start("backup");
    expect((await finished(core, backup.id)).status).toBe("success");
    await core.close();
  });

  it("P-5 删旧文件只认发布任务的私有检查结果", async () => {
    const core = await newCore();
    const vault = await tempDir("vault");
    await writeFiles(vault, { "_index.md": "x", "docs/.keep": "" });
    await core.settings.save({ vaultPath: vault, backupRootPath: await tempDir("backups") });
    const backup = core.jobs.start("backup");
    await finished(core, backup.id);
    await expect(core.jobs.deleteStale(backup.id, ["a.html"])).rejects.toMatchObject({ code: "bad_request" });
    await expect(core.jobs.deleteStale("publish-x", ["a.html"])).rejects.toMatchObject({ code: "not_found" });
  });

  it("P-3 未上传的改动：没设置内容仓库时报 not_configured", async () => {
    const core = await newCore();
    await expect(core.git.changes()).rejects.toMatchObject({ code: "not_configured" });
  });
});
