import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { makeRepo, remoteHead } from "./git.ts";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { exact } from "./ui.ts";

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
async function openPanel(window: Page, name: "上传" | "发布") {
  await window.getByRole("button", { name, exact: true }).click();
  if (name === "上传") await window.getByRole("dialog", { name: "选择上传内容" }).getByRole("button", { name: "资料库" }).click();
  const panel = window.getByRole("dialog", { name, exact: true });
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

test("CFG-03 未配置发布时从发布面板直达站点发布，构建草稿会被拒绝", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  dirs.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "发布");
    await panel.getByRole("button", { name: "设置站点发布" }).click();
    const dialog = window.getByRole("dialog", { name: "设置", exact: true });
    const command = dialog.getByLabel("构建命令");
    await expect(command).toHaveValue("hugo");
    await command.fill("hugo --buildDrafts");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toContainText("私有文章");
    await expect(dialog.getByRole("button", { name: "检查发布配置" })).toBeVisible();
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
    await expect(panel.getByRole("button", { name: "开始上传" })).toBeDisabled();
    await panel.getByText("已核实为公开仓库", { exact:true }).click();
    await expect(panel).toContainText("任何人都能从公开 Git 仓库读取私有文章及其提交历史");
    await expect(panel.getByRole("button", { name: "开始上传" })).toBeEnabled();
    await panel.getByText("已核实仅本人或授权人员可访问", { exact: true }).click();
    await panel.getByRole("button", { name: "开始上传" }).click();
    await expect(panel.locator(".el-alert")).toContainText(/上传完成：docs: update \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/, { timeout: 30000 });
    await expect(panel.locator(".el-alert")).toContainText("提交信息：docs: update");
    expect(remoteHead(remote)).toMatch(/^docs: update /);
    await expect(panel.locator(".changes")).toContainText("没有未上传的改动");
    await expect(panel.locator(".log-view")).toContainText("$ git push");
  } finally {
    await app.close();
  }
});

test("UP-01 仅本次变更提示疑似凭据，确认后上传，刷新清除确认", async () => {
  const vault = makeFixtureVault();
  dirs.push(vault);
  writeVaultFile(vault, "docs/历史.md", "token=old_example");
  const remote = makeRepo(vault, tempDir("remote"));
  writeVaultFile(vault, "教程.txt", "password=example_only");
  const dataDir = makeDataDir(vault);
  dirs.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const panel = await openPanel(window, "上传");
    const start = panel.getByRole("button", { name: "开始上传" });
    const confirm = panel.getByRole("checkbox", { name: "我已核对以上提示，确认继续上传" });
    await expect(panel).toContainText("疑似凭据");
    await expect(panel).toContainText("教程.txt");
    await expect(panel).not.toContainText(/历史\.md|example_only/);
    await expect(confirm).toBeDisabled();
    await panel.getByText("已核实仅本人或授权人员可访问").click();
    await expect(start).toBeDisabled();
    await panel.getByText("我已核对以上提示，确认继续上传").click();
    await expect(start).toBeEnabled();
    await panel.getByText("已核实为公开仓库", { exact: true }).click();
    await expect(confirm).not.toBeChecked();
    await expect(start).toBeDisabled();
    await panel.getByText("我已核对以上提示，确认继续上传").click();
    await panel.getByRole("button", { name: "刷新" }).click();
    await expect(confirm).not.toBeChecked();
    await panel.getByText("已核实仅本人或授权人员可访问").click();
    await expect(start).toBeDisabled();
    await panel.getByText("我已核对以上提示，确认继续上传").click();
    await start.click();
    await expect(panel).toContainText("上传完成", { timeout: 30000 });
    expect(remoteHead(remote)).toMatch(/^docs: update /);
    await expect(panel).not.toContainText(/example_only|疑似凭据/);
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
    await expect(window.locator(".toolbar .job-status")).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("J-4 J-5 取消：顶栏显示「发布中」，取消后写明停在哪一步；再打开发布面板显示的还是这一次", async () => {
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
    await expect(window.locator(".toolbar .job-status")).toHaveCount(0);
    await panel.locator(".el-dialog__headerbtn").click();

    await expect(panel).toBeHidden();
    await window.getByRole("button", { name: "发布", exact: true }).click();
    await expect(panel).toBeVisible();
    await expect(panel.locator(".el-alert")).toContainText("已取消");
  } finally {
    await app.close();
  }
});
