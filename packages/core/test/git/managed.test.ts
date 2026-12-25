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

async function fixture(extra: Record<string, string> = {}) {
  const { work, remote } = await makeRepoPair({ "_index.md": "首页", "docs/a.md": "旧文", ...extra });
  await enableFormat(work);
  const files = new WorkspaceFiles(work, () => {});
  const settings = settingsSchema.parse({ vaultPath: work });

  await writeFiles(work, { [tool]: Buffer.from([0, 1, 2, 255]) });
  const plan = () => reviewUpload(files, settings);
  const upload = (token: string, access: "private" | "public" = "private", confirmedWarnings = false) =>
    runJob("upload", job => uploadChecked(job, files, settings, { token, access, confirmedWarnings }));
  return { work, remote, files, plan, upload };
}

it("UP-01 只检查 Git 变化，旧文章和未变的自定义文件不拦截，忽略规则不影响已跟踪文件", repeatedUpload, async () => {
  const key = ".harness/tech-principle-doc/scripts/check_doc.py";
  const { work, remote, plan, upload } = await fixture({
    "docs/old.md": "password=example-only\n", "config.txt": "旧内容", ".harness/legacy.md": "token=old_example",
  });
  await writeFiles(work, {
    ".gitignore": "config.txt\n*.local\n*.exe\n", "ignored.local": "token=ignored_example",
    [key]: "print(1)", "config.txt": "新内容", "root.txt": "不受目录限制",
  });
  git(work, "add", "--", "root.txt");
  const { view } = await plan();
  expect(view.problems).toEqual([]);
  expect(view.credentials).toEqual([]);
  expect(view.entries.map(x => x.path).sort()).toEqual([".gitignore", key, marker, "config.txt", "root.txt"].sort());
  expect((await changeDiff(work, key, "worktree")).content).toBe("print(1)");
  const job = await upload(view.token);
  expect(job, job.message ?? "").toMatchObject({ status:"success" });
  expect(git(remote, "show", "main:" + key)).toBe("print(1)");
  expect(git(remote, "show", "main:config.txt")).toBe("新内容");
  expect(git(remote, "ls-tree", "-r", "--name-only", "main")).not.toMatch(/ignored\.local|demo\.exe/);
});

it("UP-01 疑似凭据需本次单独确认，改内容使确认失效，确认后能推送且不泄露值", repeatedUpload, async () => {
  const { work, remote, plan, upload } = await fixture();
  const key = "extra/.env";
  await writeFiles(work, { [key]: "token=example-first" });
  const { view } = await plan();
  expect(view.problems).toEqual([]);
  expect(view.credentials).toEqual([key]);
  expect(JSON.stringify(view)).not.toContain("example-first");
  const denied = await upload(view.token);
  expect(denied.status).toBe("failed");
  expect(git(work, "diff", "--cached", "--name-only")).toBe("");
  await writeFiles(work, { [key]: "token=example-second" });
  expect((await upload(view.token, "private", true)).status).toBe("failed");
  const job = await upload((await plan()).view.token, "private", true);
  expect(job, job.message ?? "").toMatchObject({ status:"success" });
  expect(JSON.stringify(job)).not.toContain("example-second");
  expect(git(remote, "show", "main:" + key)).toBe("token=example-second");
  expect((await plan()).view.credentials).toEqual([]);
});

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

it("UP-01 暂存和待推历史单独核对凭据，不显示值，确认后补推", repeatedUpload, async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { "project/code.ts": "password=fixture_staged" });
  git(work, "add", "project/code.ts");
  await fs.unlink(path.join(work, "project/code.ts"));
  const staged = await plan();
  expect(staged.view.credentials).toEqual(["暂存区 project/code.ts"]);
  expect((await upload(staged.view.token)).status).toBe("failed");
  expect(git(work, "show", ":project/code.ts")).toBe("password=fixture_staged");
  git(work, "reset", "-q", "HEAD", "project/code.ts");
  const secret = "fixture-only-secret";
  await writeFiles(work, { "docs/a.md": "api_key=" + secret });
  git(work, "commit", "-qam", "含凭据");
  await writeFiles(work, { "docs/a.md": "已清理" });
  git(work, "commit", "-qam", "删除凭据");
  const { view } = await plan();
  expect(view.ahead).toBe(2);
  expect(view.problems).toEqual([]);
  expect(view.credentials).toEqual([view.pending[0].commit.slice(0, 12) + " docs/a.md"]);
  expect(JSON.stringify(view)).not.toContain(secret);
  expect((await upload(view.token)).status).toBe("failed");
  expect((await upload(view.token, "private", true)).status).toBe("success");
});

it("UP-01 被忽略的工具不添加也不阻止其他改动", repeatedUpload, async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { ".gitignore": "*.exe\n" });
  const { view } = await plan();
  expect(view.entries.map(entry => entry.path)).not.toContain(tool);
  expect((await upload(view.token)).status).toBe("success");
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

it("UP-01 Git 正常换行转换可上传，工作区原件保留", async () => {
  const { work, plan, upload } = await fixture();
  await writeFiles(work, { ".gitattributes": "*.md text eol=lf\n", "docs/a.md": "原件\r\n" });
  const result = await upload((await plan()).view.token);
  expect(result, result.message ?? "").toMatchObject({ status: "success" });
  expect(git(work, "show", "HEAD:docs/a.md")).toBe("原件\n");
  expect(await fs.readFile(path.join(work, "docs/a.md"), "utf8")).toBe("原件\r\n");
});

it("UP-01 提交钩子新增疑似凭据须重新核对提交说明，确认后可补推", repeatedUpload, async () => {
  const { work, remote, plan, upload } = await fixture();
  const before = git(remote, "rev-parse", "main");
  const hook = path.join(work, ".git/hooks/commit-msg");
  await fs.writeFile(hook, '#!/bin/sh\necho "password=hook_example" >> "$1"\n', { mode: 0o755 });
  const result = await upload((await plan()).view.token, "public", true);
  expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("提交说明") });
  expect(JSON.stringify(result)).not.toContain("hook_example");
  expect(git(remote, "rev-parse", "main")).toBe(before);
  const { view } = await plan();
  expect(view.credentials).toEqual(["提交说明 " + view.pending[0].commit]);
  expect((await upload(view.token)).status).toBe("failed");
  expect((await upload(view.token, "public", true)).status).toBe("success");
  expect(git(remote, "rev-parse", "main")).toBe(view.pending[0].commit + "\n");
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

it("UP-01 不要求 Git 变更事先在应用内登记", async () => {
  const { plan, work, upload } = await fixture();
  await writeFiles(work, { "skills/extra/scripts/unregistered.sh": "原件" });
  const result = await upload((await plan()).view.token);
  expect(result.status).toBe("success");
  expect(git(work, "show", "HEAD:skills/extra/scripts/unregistered.sh")).toBe("原件");
  expect(git(work, "diff", "--cached", "--name-only")).toBe("");
});

it("UP-01 待推历史保留已删除脚本的提交和路径，不检查资料归属", async () => {
  const { work, plan, upload } = await fixture();
  const key = "skills/unowned/scripts/run.sh";
  await writeFiles(work, { [key]: "echo skipped" });
  git(work, "add", key);
  git(work, "commit", "-qm", "误提交");
  const head = git(work, "rev-parse", "--short=12", "HEAD").trim();
  git(work, "rm", "-q", key);
  git(work, "commit", "-qm", "删除脚本");
  const { view } = await plan();
  expect(view.problems).toEqual([]);
  expect(view.pending[0].paths).toContain(key);
  expect(view.sensitive).toContain(head + " " + key);
  expect((await upload(view.token)).status).toBe("success");
});
