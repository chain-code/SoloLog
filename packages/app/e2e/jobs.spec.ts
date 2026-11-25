import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { makeRepo, remoteHead } from "./git.ts";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { exact, moreMenu } from "./ui.ts";

const FAKE_HUGO = path.resolve(import.meta.dirname, "../../core/test/fixtures/fake-hugo.mjs");
const PRIVATE = { path: "content/docs/secret.md", title: "私有笔记", permalink: "https://example.com/docs/secret/" };
const dirs: string[] = [];

function tempDir(name: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `sololog-e2e-${name}-`));
  dirs.push(dir);
  return dir;
}

/** 临时目录里放一个叫 hugo 的可执行文件（Windows 上是 hugo.cmd），转给假 hugo */
function fakeHugo(): string {
  const bin = tempDir("bin");
  if (process.platform === "win32") {
    const shim = path.join(bin, "hugo.cmd");
    writeFileSync(shim, `@"${process.execPath}" "${FAKE_HUGO}" %*\r\n`);
    return shim;
  }
  const shim = path.join(bin, "hugo");
  writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_HUGO}" "$@"\n`, { mode: 0o755 });
  return shim;
}

/** 打开一种任务的面板（顶栏按钮），点主按钮 */
async function openPanel(window: Page, name: "上传" | "发布" | "备份") {
  await window.getByRole("button", { name, exact: true }).click();
  const panel = window.getByRole("dialog", { name });
  await expect(panel).toBeVisible();
  return panel;
}

test.afterEach(() => {
  for (const key of ["FAKE_HUGO_DEST", "FAKE_HUGO_DRAFTS", "FAKE_HUGO_SLEEP"]) {
    delete process.env[key];
  }
});

test.afterAll(() => {
  dirs.splice(0).forEach(removeDir);
});

test("P-6 J-1 备份：面板里有路径、阶段、日志；完成后显示备份目录，按钮变成「再次备份」", async () => {
  const vault = makeFixtureVault();
  dirs.push(vault);
  const backups = tempDir("backups");
  const dataDir = makeDataDir(vault, { backupRootPath: backups });
  dirs.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "备份");
    await expect(panel.locator(".paths")).toContainText(backups);
    await expect(panel.locator(".log-view")).toContainText("点击“开始备份”后显示实时日志");
    await panel.getByRole("button", { name: "开始备份" }).click();
    await expect(panel.locator(".el-alert")).toContainText("备份完成");
    await expect(panel.getByRole("button", { name: "再次备份" })).toBeVisible();
    await expect(panel.locator(".log-view")).toContainText("扫描完成");
    const [snapshot] = readdirSync(backups);
    expect(snapshot).toMatch(/^\d{4}年\d{2}月\d{2}日\d{2}时\d{2}分\d{2}秒-备份$/);
    expect(existsSync(path.join(backups, snapshot ?? "", "docs", "示例 demo", "rich.md"))).toBe(true);
    await expect(panel.locator(".el-alert")).toContainText(snapshot ?? "");
    await expect(window.locator(".toolbar .job-status")).toHaveText(exact("空闲"));
  } finally {
    await app.close();
  }
});

test("P-3 P-1 上传：先列出未上传的改动、看差异；上传后推到远端，列表清空", async () => {
  const vault = makeFixtureVault();
  dirs.push(vault);
  const remote = makeRepo(vault, tempDir("remote"));
  writeVaultFile(vault, "docs/示例 demo/other.md", "---\ntitle: 另一篇文章\nweight: 2\n---\n\n## 另一篇的小节\n\n改过的正文。\n");
  const dataDir = makeDataDir(vault);
  dirs.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "上传");
    await expect(panel.locator(".changes-title")).toHaveText(exact("未上传的改动（1 个）"));
    const entry = panel.locator(".entry", { hasText: "docs/示例 demo/other.md" });
    await expect(entry).toContainText("修改");
    await entry.click();
    const diff = window.getByRole("dialog", { name: "docs/示例 demo/other.md" });
    await expect(diff.locator("td.d2h-ins:not(.d2h-code-linenumber)")).toContainText("改过的正文");
    await diff.locator(".el-dialog__headerbtn").click();
    await expect(diff).toBeHidden();
    await panel.getByRole("button", { name: "开始上传" }).click();
    await expect(panel.locator(".el-alert")).toContainText(/上传完成：docs: update \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
    await expect(panel.locator(".el-alert")).toContainText("提交信息：docs: update");
    expect(remoteHead(remote)).toMatch(/^docs: update /);
    await expect(panel.locator(".changes")).toContainText("没有未上传的改动");
    await expect(panel.locator(".log-view")).toContainText("$ git push");
  } finally {
    await app.close();
  }
});

test("P-4 P-5 发布（假 hugo）：私有检查找到以前留下的旧文件，删掉后重新发布成功", async () => {
  const vault = makeFixtureVault();
  dirs.push(vault);
  const hugoRoot = tempDir("hugo");
  const deploy = tempDir("deploy");
  writeFileSync(path.join(deploy, "README.md"), "部署仓库\n");
  // 以前公开时发布过的页面和搜索数据
  const oldPage = path.join(deploy, "docs", "secret", "index.html");
  execFileSync(process.execPath, ["-e", `require("fs").mkdirSync(${JSON.stringify(path.dirname(oldPage))}, { recursive: true })`]);
  writeFileSync(oldPage, "<html>以前公开时的私有笔记</html>");
  writeFileSync(path.join(deploy, "en.search-data.min.old.json"), JSON.stringify([{ href: "/docs/secret/", title: "私有笔记" }]));
  const long = new Date(2020, 0, 1);
  utimesSync(oldPage, long, long);
  utimesSync(path.join(deploy, "en.search-data.min.old.json"), long, long);
  const remote = makeRepo(deploy, tempDir("remote"));
  process.env.FAKE_HUGO_DEST = deploy;
  process.env.FAKE_HUGO_DRAFTS = JSON.stringify([PRIVATE]);
  const dataDir = makeDataDir(vault, { hugoProjectPath: hugoRoot, deployRepoPath: deploy, buildCommand: `"${fakeHugo()}"` });
  dirs.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "发布");
    await expect(panel.locator(".paths")).toContainText(deploy);
    await panel.getByRole("button", { name: "开始发布" }).click();
    await expect(panel.locator(".el-alert")).toContainText("1 篇私有文章还在部署仓库里，已中止发布");
    await expect(panel.locator(".findings")).toContainText("私有笔记");
    await expect(panel.locator(".findings")).toContainText("docs/secret/index.html");
    await expect(panel.locator(".findings")).toContainText("以前留下的");
    await expect(window.locator(".toolbar .job-status")).toHaveText(exact("异常"));
    expect(remoteHead(remote)).toBe("init");

    await panel.getByRole("button", { name: "删除这些旧文件后重新发布" }).click();
    await window.getByRole("dialog", { name: "删除旧文件" }).getByRole("button", { name: "删除并重新发布" }).click();
    await expect(panel.locator(".el-alert")).toContainText(/发布完成：docs: update \d{4}-\d{2}-\d{2}/);
    expect(existsSync(oldPage)).toBe(false);
    expect(remoteHead(remote)).toMatch(/^docs: update /);
    await expect(panel.locator(".log-view")).toContainText("私有检查通过：1 篇私有文章都不在站点里");
    await expect(window.locator(".toolbar .job-status")).toHaveText(exact("空闲"));
  } finally {
    await app.close();
  }
});

test("J-4 J-5 J-6 取消：顶栏显示「发布中」，取消后写明停在哪一步；最近的任务里能找到它", async () => {
  const vault = makeFixtureVault();
  dirs.push(vault);
  const hugoRoot = tempDir("hugo");
  const deploy = tempDir("deploy");
  writeFileSync(path.join(deploy, "README.md"), "部署仓库\n");
  makeRepo(deploy, tempDir("remote"));
  process.env.FAKE_HUGO_DEST = deploy;
  process.env.FAKE_HUGO_SLEEP = "60000";
  const dataDir = makeDataDir(vault, { hugoProjectPath: hugoRoot, deployRepoPath: deploy, buildCommand: `"${fakeHugo()}"` });
  dirs.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "发布");
    await panel.getByRole("button", { name: "开始发布" }).click();
    await expect(panel.locator(".log-view")).toContainText("Start building sites");
    await expect(window.locator(".toolbar .job-status")).toHaveText(exact("发布中"));
    await expect(panel.getByRole("button", { name: "执行中..." })).toBeDisabled();
    // 关掉面板任务照常跑，再打开接着显示它（J-1）
    await panel.locator(".el-dialog__headerbtn").click();
    await expect(panel).toBeHidden();
    await window.locator(".toolbar .job-status").click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "取消发布" }).click();
    await expect(panel.locator(".el-alert")).toContainText("已取消：停在 build 这一步");
    await expect(window.locator(".toolbar .job-status")).toHaveText(exact("空闲"));
    await panel.locator(".el-dialog__headerbtn").click();

    await moreMenu(window, "查看最近的任务…");
    const recent = window.getByRole("dialog", { name: "最近的任务" });
    await expect(recent.locator(".el-table__row")).toHaveCount(1);
    await expect(recent.locator(".el-table__row")).toContainText("已取消");
    await recent.locator(".el-table__row").click();
    await expect(panel).toBeVisible();
    await expect(panel.locator(".el-alert")).toContainText("已取消");
  } finally {
    await app.close();
  }
});
