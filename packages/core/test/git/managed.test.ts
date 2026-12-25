import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { settingsSchema } from "../../src/contract/settings.ts";
import { changeDiff } from "../../src/upload/changes.ts";
import { checkSize } from "../../src/upload/scope.ts";
import { uploadChecked } from "../../src/upload/managed.ts";
import { reviewUpload } from "../../src/upload/review.ts";
import { enableFormat } from "../../src/git/isolation.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, writeFiles } from "../helpers.ts";
import { cloneRepo, git, makeRepoPair } from "../gitHelpers.ts";
import { logText, runJob } from "../jobRun.ts";

afterEach(cleanupTempDirs);

it("UP-01 任务日志与错误消息不回显 Git 地址中的令牌或凭据", async () => {
  const value = "fixture-only-secret";
  const job = await runJob("upload", async context => {
    context.log("stderr", "https://user:" + value + "@example.invalid/r.git");
    throw new Error("token=" + value);
  });
  expect(JSON.stringify(job)).not.toContain(value);
});

it("UP-01 已知的远端单文件限制定位到原件，不替用户转存", () => {
  const limit = 100 * 1024 * 1024;
  const remote = "git@github.com:fixture/local.git";
  expect(() => checkSize("源.exe", limit, remote)).not.toThrow();
  expect(() => checkSize("源.exe", limit + 1, remote)).toThrow("源.exe");
});

const tool = "tools/资源/bin/demo.exe";
const marker = ".solobase/format.json";
// 同一场景要在两个真实检出中多次核对和上传。Windows 并行运行 Electron 时启动 Git 较慢。
const repeatedUpload = { timeout: 60000 };

async function fixture() {
  const { work, remote } = await makeRepoPair({ "_index.md": "首页", "docs/a.md": "旧文" });
  await enableFormat(work);
  const files = new WorkspaceFiles(work, () => {});
  const settings = settingsSchema.parse({ vaultPath: work });
  const inventory = async () => ["_index.md", "docs/a.md", marker, tool];
  await writeFiles(work, { [tool]: Buffer.from([0, 1, 2, 255]) });
  const plan = () => reviewUpload(files, settings, inventory);
  const upload = (token: string, access: "private" | "public" = "private") =>
    runJob("upload", job => uploadChecked(job, files, settings, inventory, { token, access }));
  return { work, remote, files, plan, upload };
}

it("UP-01 未核实不暂存，改目标、改暂存内容或改原件后不能沿用核实", repeatedUpload, async () => {
  const { work, remote, plan, upload } = await fixture();
  const { view } = await plan();
  expect(view).toMatchObject({ branch: "main", destination: "main", remote, ahead: 0, problems: [] });
  expect((await upload("")).status).toBe("failed");
  expect((await upload(view.token, "public")).status).toBe("failed");
  expect(git(work, "diff", "--cached", "--name-only")).toBe("");
  git(work, "add", "--", tool);
  expect((await upload(view.token)).status).toBe("failed");
  const staged = await plan();
  expect(staged.view.entries).toContainEqual(expect.objectContaining({ path: tool, scope: "index" }));
  await writeFiles(work, { [tool]: Buffer.from([0, 5, 2, 255]) });
  expect((await upload(staged.view.token)).status).toBe("failed");
  expect(git(work, "rev-parse", "HEAD")).toBe(git(remote, "rev-parse", "main"));
});

it("UP-01 已核实的原件按字节推到当前分支，推送后断联再重试不重复提交", repeatedUpload, async () => {
  const { work, remote, plan, upload } = await fixture();
  const { view } = await plan();
  const job = await upload(view.token);
  expect(job, job.message ?? "").toMatchObject({ status: "success" });
  const second = await cloneRepo(remote);
  expect(await fs.readFile(path.join(second, tool))).toEqual(await fs.readFile(path.join(work, tool)));
  expect(logText(job).join("\n")).toContain("$ git add");
  expect(logText(job).join("\n")).not.toContain("git add .");
  const head = git(remote, "rev-parse", "main").trim();
  git(work, "update-ref", "refs/remotes/origin/main", "HEAD^");
  const stale = await plan();
  expect(stale.view.ahead).toBe(1);
  const retry = await upload(stale.view.token);
  expect(retry, retry.message ?? "").toMatchObject({ status: "success" });
  expect(logText(retry).join("\n")).not.toContain("$ git push");
  expect(git(remote, "rev-parse", "main").trim()).toBe(head);
});

it("UP-01 当前工作区已无的越界暂存和历史里的凭据必须阻断，不能显示值", repeatedUpload, async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { "project/code.ts": "外部项目" });
  git(work, "add", "project/code.ts");
  await fs.unlink(path.join(work, "project/code.ts"));
  const staged = await plan();
  expect(staged.view.problems.join()).toContain("project/code.ts");
  expect((await upload(staged.view.token)).status).toBe("failed");
  expect(git(work, "show", ":project/code.ts")).toBe("外部项目");
  git(work, "reset", "-q", "HEAD", "project/code.ts");
  const secret = "fixture-only-secret";
  await writeFiles(work, { "docs/a.md": "api_key=" + secret });
  git(work, "commit", "-qam", "含凭据");
  await writeFiles(work, { "docs/a.md": "已清理" });
  git(work, "commit", "-qam", "删除凭据");
  const { view } = await plan();
  expect(view.ahead).toBe(2);
  expect(view.problems.join()).toMatch(/凭据.*docs\/a\.md/);
  expect(JSON.stringify(view)).not.toContain(secret);
  expect((await upload(view.token)).status).toBe("failed");
});

it("UP-01 被忽略的工具原件必须定位，不能强制添加", async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { ".gitignore": "*.exe\n" });
  const { view } = await plan();
  expect(view.problems.join()).toContain(tool);
  expect((await upload(view.token)).status).toBe("failed");
  expect(git(work, "ls-files", tool)).toBe("");
});

it("UP-01 二进制两侧只返回版本、大小和 SHA-256", async () => {
  const { work } = await fixture();
  git(work, "add", "--", tool);
  await writeFiles(work, { [tool]: Buffer.from([255, 3, 2]) });
  const result = await changeDiff(work, tool, "worktree");
  expect(result).toMatchObject({
    binary: true, before: { size: 4, digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    after: { size: 3, version: expect.any(String) },
  });
  expect(result.patch).toBeUndefined();
  expect(result.content).toBeUndefined();
});

it("UP-01 同一文件两处改动显示各自差异，远端与分支未核准不能继续", async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { "docs/a.md": "暂存版本" });
  git(work, "add", "docs/a.md");
  await writeFiles(work, { "docs/a.md": "工作版本" });
  const review = await plan();
  expect(review.view.entries.filter(entry => entry.path === "docs/a.md").map(entry => entry.scope).sort()).toEqual(["index", "worktree"]);
  expect((await changeDiff(work, "docs/a.md", "index")).patch).toContain("+暂存版本");
  expect((await changeDiff(work, "docs/a.md", "worktree")).patch).toContain("-暂存版本");
  git(work, "branch", "-m", "renamed");
  expect((await upload(review.view.token)).status).toBe("failed");
  git(work, "remote", "set-url", "--push", "origin", "https://user:fixture@example.invalid/repo.git");
  await expect(plan()).rejects.toThrow(/凭据|地址/);
});

it("UP-01 过滤器更改受管字节时停在暂存，原件保留且不提交", async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { ".gitattributes": "*.md text eol=lf\n", "docs/a.md": "原件\r\n" });
  const before = git(work, "rev-parse", "HEAD");
  const result = await upload((await plan()).view.token);
  expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("docs/a.md") });
  expect(git(work, "rev-parse", "HEAD")).toBe(before);
  expect(await fs.readFile(path.join(work, "docs/a.md"), "utf8")).toBe("原件\r\n");
});

it("UP-01 提交钩子改写时保留实际提交，不推送未审内容", async () => {
  const { work, remote, plan, upload } = await fixture();
  const before = git(remote, "rev-parse", "main");
  const hook = path.join(work, ".git/hooks/pre-commit");
  await fs.writeFile(hook, "#!/bin/sh\necho hook > docs/a.md\ngit add docs/a.md\n", { mode: 0o755 });
  const result = await upload((await plan()).view.token);
  expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("docs/a.md") });
  expect(git(work, "rev-parse", "HEAD")).not.toBe(before);
  expect(git(remote, "rev-parse", "main")).toBe(before);
});

it("UP-01 合并引入新待推范围，须重新审阅才能补推，不能替用户强推", repeatedUpload, async () => {
  const { work, remote, plan, upload } = await fixture();
  const second = await cloneRepo(remote);
  await writeFiles(second, { "docs/a.md": "另一台电脑" });
  git(second, "commit", "-qam", "另一台电脑");
  git(second, "push", "-q");
  const head = git(remote, "rev-parse", "main");
  const result = await upload((await plan()).view.token);
  expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("重新核实") });
  expect(git(remote, "rev-parse", "main")).toBe(head);
  const merged = await plan();
  expect(merged.view.ahead).toBe(2);
  const retry = await upload(merged.view.token);
  expect(retry, retry.message ?? "").toMatchObject({ status: "success" });
  expect(git(remote, "rev-parse", "main")).toBe(git(work, "rev-parse", "HEAD"));
});

it("UP-01 清单外未登记文件在 git add 之前停止，不污染索引", async () => {
  const { plan, work, upload } = await fixture();
  await writeFiles(work, { "skills/extra/scripts/unregistered.sh": "原件" });
  const result = await upload((await plan()).view.token);
  expect(result.status).toBe("failed");
  expect(logText(result).join("\n")).not.toContain("$ git add");
  expect(git(work, "diff", "--cached", "--name-only")).toBe("");
});

it("UP-01 待推历史里新增又删除的无归属脚本不能靠私有仓确认放行", async () => {
  const { work, plan, upload } = await fixture();
  const key = "skills/unowned/scripts/run.sh";
  await writeFiles(work, { [key]: "echo skipped" });
  git(work, "add", key);
  git(work, "commit", "-qm", "误提交");
  const head = git(work, "rev-parse", "--short=12", "HEAD").trim();
  git(work, "rm", "-q", key);
  git(work, "commit", "-qm", "删除脚本");
  const { view } = await plan();
  expect(view.problems.join()).toContain(key);
  expect(view.problems.join()).toContain(head);
  expect((await upload(view.token)).status).toBe("failed");
});
