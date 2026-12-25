import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { JobState } from "../src/contract/jobs.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { cloneRepo, makeRepoPair } from "./gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function newCore() {
  return createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger });
}

async function confirmUpload(core: Awaited<ReturnType<typeof newCore>>) {
  const { token } = await core.git.changes();
  return { token };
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

describe("任务的装配（J-1～J-5）", () => {
  it("C-4 构建命令：不能为空，带 -D 的保存不了", async () => {
    const core = await newCore();
    expect((await core.settings.view()).settings.buildCommand).toBe("hugo");
    await core.settings.save({ buildCommand: "  hugo --minify  " });
    expect((await core.settings.view()).settings.buildCommand).toBe("hugo --minify");
    await expect(core.settings.save({ buildCommand: "hugo -D" })).rejects.toMatchObject({
      code: "bad_request",
      details: { field: "buildCommand" },
    });
    expect((await core.settings.view()).settings.buildCommand).toBe("hugo --minify");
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
    const started = core.jobs.start("upload", await confirmUpload(core));
    expect(started.paths).toEqual([{ label: "内容仓库", path: realpathSync.native(work) }]);
    const job = await finished(core, started.id);
    expect(job.status).toBe("success");
    expect(states.at(-1)?.status).toBe("success");
    expect(logLines).toBe(job.logs.length);
    expect(core.jobs.last().map((item) => item.id)).toEqual([started.id]);
  });

  it("J-2 上传占用内容仓库：在跑时再开始上传报 busy，发布可以同时开始；J-5 每种只留最近一次", async () => {
    const core = await newCore();
    const { work } = await makeRepoPair({ "_index.md": "首页\n", "docs/a.md": "a\n" });
    await core.settings.save({ vaultPath: work });
    const upload = core.jobs.start("upload", await confirmUpload(core));
    expect(() => core.jobs.start("upload")).toThrow(expect.objectContaining({ code: "busy", message: "上传任务正在执行" }));
    // 发布占用的是 Hugo 工程和部署仓库，可以同时开始（这里没设置，自己失败）
    const publish = core.jobs.start("publish");
    expect((await finished(core, publish.id)).message).toBe("没有设置 Hugo 工程，请先在设置里选择");
    await finished(core, upload.id);
    const again = core.jobs.start("upload", await confirmUpload(core));
    expect((await finished(core, again.id)).status).toBe("success");
    expect(core.jobs.last().map((item) => item.id).sort()).toEqual([again.id, publish.id].sort());
    expect(() => core.jobs.get(upload.id)).toThrow(expect.objectContaining({ code: "not_found" }));
    await core.close();
  });

  it("J-2 UP-01 Hugo 工程与资料仓库同目录时按 Git 规则上传，发布与上传互斥", async () => {
    const core = await newCore();
    const { work } = await makeRepoPair({ "_index.md": "首页", "docs/a.md": "正文", ".gitignore": "public/\n" });
    await core.settings.save({ vaultPath: work, hugoProjectPath: work });
    await writeFiles(work, { "hugo.toml": "title = '测试'", "public/index.html": "忽略" });
    const { entries, token } = await core.git.changes();
    expect(entries.map(entry => entry.path)).toEqual(["hugo.toml"]);
    const upload = core.jobs.start("upload", { token });
    expect(() => core.jobs.start("publish")).toThrow(expect.objectContaining({ code: "busy" }));
    expect((await finished(core, upload.id)).status).toBe("success");
    await core.close();
  });

  it("P-5 删旧文件只认发布任务的私有检查结果", async () => {
    const core = await newCore();
    const vault = await tempDir("vault");
    await writeFiles(vault, { "_index.md": "x", "docs/.keep": "" });
    await core.settings.save({ vaultPath: vault });
    // 不是 git 仓库：上传自己失败
    const upload = core.jobs.start("upload");
    await finished(core, upload.id);
    await expect(core.jobs.deleteStale(upload.id, ["a.html"])).rejects.toMatchObject({ code: "bad_request" });
    await expect(core.jobs.deleteStale("publish-x", ["a.html"])).rejects.toMatchObject({ code: "not_found" });
  });

  it("P-3 未上传的改动：没设置内容仓库时报 not_configured", async () => {
    const core = await newCore();
    await expect(core.git.changes()).rejects.toMatchObject({ code: "not_configured" });
  });

  it("UP-01 经宿主核对后，第二个客户端能读取私有未完成待办和受管附件", { timeout: 60000 }, async () => {
    const { work, remote } = await makeRepoPair({ "_index.md": "首页", "docs/a.md": "文章" });
    const core = await newCore();
    const other = await newCore();
    try {
      await core.settings.save({ vaultPath: work });
      const { binding } = await core.workspace.list();
      const { sourceId } = await core.workspace.enable({ binding, confirmed: true });
      const saved = await core.workspace.save({
        binding,
        draft: {
          id: randomUUID(), type: "skill", title: "私有待办", folder: "", body: "", private: true,
          skill: { scenario: "", inputs: "", result: "", steps: [], example: "" },
        },
        attachment: { path: "bin/example.exe", purpose: "测试", base64: "AAEC" },
      });
      const review = await core.git.changes();
      expect(review.problems).toEqual([]);
      expect(review.sensitive.join()).toContain("inbox/");
      const denied = core.jobs.start("upload", { token: "0".repeat(64) });
      expect((await finished(core, denied.id)).status).toBe("failed");
      const started = core.jobs.start("upload", await confirmUpload(core));
      const result = await finished(core, started.id);
      expect(result.status, result.message ?? "").toBe("success");
      await other.settings.save({ vaultPath: await cloneRepo(remote) });
      const state = await other.workspace.list();
      expect(state.sourceId).toEqual(sourceId);
      expect(await other.workspace.draft({ binding: state.binding, id: saved.id })).toEqual(saved);
    } finally {
      await Promise.all([core.close(), other.close()]);
    }
  });
});
