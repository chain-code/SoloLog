import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSnapshotDir, PARTIAL_SUFFIX, runBackup, snapshotName } from "../../src/backup/backup.ts";
import { JobRunner } from "../../src/jobs/runner.ts";
import { git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";
import { logText, runJob } from "../jobRun.ts";

afterEach(cleanupTempDirs);

const FIXED = new Date(2026, 10, 23, 9, 8, 7);

async function listFiles(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

describe("P-6 一键备份", () => {
  it("P-6 备份目录的名字带时间，同名已存在时加 -01、-02；复制时先用「（未完成）」的名字", async () => {
    expect(snapshotName(FIXED)).toBe("2026年11月23日09时08分07秒-备份");
    const root = await tempDir("backups");
    const first = await createSnapshotDir(root, "x-备份");
    expect(path.basename(first.partial)).toBe(`x-备份${PARTIAL_SUFFIX}`);
    await fs.rename(first.partial, first.final);
    const second = await createSnapshotDir(root, "x-备份");
    const third = await createSnapshotDir(root, "x-备份");
    expect([first.final, second.final, third.final].map((dir) => path.basename(dir))).toEqual(["x-备份", "x-备份-01", "x-备份-02"]);
  });

  it("P-6 整个内容仓库复制一份（含 .git/）；日志记目录数、文件数、总大小和进度", async () => {
    const files: Record<string, string> = { "_index.md": "首页\n" };
    for (let index = 0; index < 30; index += 1) {
      files[`docs/文章${index}.md`] = `第 ${index} 篇\n`;
    }
    const { work: source } = await makeRepoPair(files);
    const backupRoot = path.join(await tempDir("backups"), "还不存在");
    const job = await runJob("backup", (context) => runBackup(context, { source, backupRoot, now: () => FIXED }));
    expect(job).toMatchObject({ status: "success", stage: "copy", message: "备份完成" });
    const snapshot = path.join(backupRoot, "2026年11月23日09时08分07秒-备份");
    expect(job.result.snapshotPath).toBe(snapshot);
    expect(await listFiles(snapshot)).toEqual(await listFiles(source));
    expect(git(snapshot, "log", "-1", "--format=%s").trim()).toBe("init");
    const text = logText(job);
    expect(text.some((line) => /^扫描完成：\d+ 个目录，\d+ 个文件，共 .+B$/.test(line))).toBe(true);
    const progress = text.filter((line) => line.startsWith("正在复制第"));
    expect(progress[0]).toMatch(/^正在复制第 1\/\d+ 个文件：/);
    expect(progress.some((line) => line.startsWith("正在复制第 25/"))).toBe(true);
    expect(text.some((line) => /^已复制 (\d+)\/\1 个文件/.test(line))).toBe(true);
  });

  it("P-6 没设置备份目录：失败并提示去设置；备份目录不能在内容仓库里", async () => {
    const source = await tempDir("vault");
    await writeFiles(source, { "_index.md": "x" });
    const unset = await runJob("backup", (context) => runBackup(context, { source, backupRoot: "" }));
    expect(unset).toMatchObject({ status: "failed", message: "没有设置备份目录，请先在设置里选择" });
    const inside = await runJob("backup", (context) => runBackup(context, { source, backupRoot: path.join(source, "backups") }));
    expect(inside).toMatchObject({ status: "failed", message: "备份目录不能放在内容仓库里面，请在设置里换一个" });
  });

  it("P-6 备份目录是指回内容仓库里的链接（junction）：按真实路径认出来，不会把自己复制进自己", async () => {
    const source = await tempDir("vault");
    await writeFiles(source, { "_index.md": "x", "inner/a.md": "a" });
    const link = path.join(await tempDir("links"), "backups");
    try {
      await fs.symlink(path.join(source, "inner"), link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return;
    }
    const job = await runJob("backup", (context) => runBackup(context, { source, backupRoot: link }));
    expect(job).toMatchObject({ status: "failed", message: "备份目录不能放在内容仓库里面，请在设置里换一个" });
    expect(await fs.readdir(path.join(source, "inner"))).toEqual(["a.md"]);
  });

  it("J-4 复制中取消：任务记「已取消」，停在 copy；已经复制的留着", async () => {
    const files: Record<string, string> = {};
    for (let index = 0; index < 200; index += 1) {
      files[`docs/${index}.md`] = "x".repeat(1000);
    }
    const source = await tempDir("vault");
    await writeFiles(source, files);
    const backupRoot = await tempDir("backups");
    let runner: JobRunner | null = null;
    runner = new JobRunner({
      // 一进入 copy 阶段就取消
      onState: (state) => {
        if (state.stage === "copy" && state.status === "running") {
          runner?.cancel(state.id);
        }
      },
      onLog: () => undefined,
    });
    const started = runner.start({
      kind: "backup",
      resources: [],
      paths: [],
      run: (context) => runBackup(context, { source, backupRoot, now: () => FIXED }),
    });
    let job = runner.get(started.id);
    while (job.status === "running") {
      await new Promise((resolve) => setTimeout(resolve, 20));
      job = runner.get(started.id);
    }
    expect(job.status).toBe("cancelled");
    expect(job.message).toBe("已取消：停在 copy 这一步。已经完成的 prepare、scan 不会撤销");
    // 没复制完的备份带着「（未完成）」，一眼看得出不完整
    expect(job.result.snapshotPath).toBe(path.join(backupRoot, `2026年11月23日09时08分07秒-备份${PARTIAL_SUFFIX}`));
    expect(await fs.readdir(backupRoot)).toEqual([`2026年11月23日09时08分07秒-备份${PARTIAL_SUFFIX}`]);
  });
});
