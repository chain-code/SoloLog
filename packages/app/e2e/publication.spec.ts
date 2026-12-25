import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { git, makeRepo, remoteHead } from "./git.ts";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { treeItem } from "./ui.ts";

const dirs: string[] = [];
const libraries = ["知识库", "开源收藏", "工具库", "Skills", "Agents", "工作流"];

function temporary(): string {
  const folder = mkdtempSync(path.join(os.tmpdir(), "solobase-publication-"));
  dirs.push(folder);
  return folder;
}

function source(): string {
  const vault = makeFixtureVault();
  dirs.push(vault);
  mkdirSync(path.join(vault, ".solobase"));
  writeVaultFile(vault, ".solobase/format.json", JSON.stringify({ version: 1, sourceId: randomUUID() }));
  writeVaultFile(vault, "docs/示例 demo/rich.md", "---\ntitle: 发布示例\n---\n\n首版正文。\n");
  makeRepo(vault, temporary());
  return vault;
}

function settings() {
  const hugoProjectPath = temporary();
  const deployRepoPath = temporary();
  const remote = temporary();
  const win = process.platform === "win32";
  const shim = path.join(temporary(), win ? "hugo.cmd" : "hugo");
  const fake = path.resolve(import.meta.dirname, "../../core/test/fixtures/fake-hugo.mjs");
  const tool = `"${process.execPath}" "${fake}"`;
  writeFileSync(shim, win ? `@${tool} %*\r\n` : `#!/bin/sh\nexec ${tool} "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(hugoProjectPath, "hugo.toml"), 'baseURL = "https://example.org/"\n');
  git(remote, "init", "-q", "--bare", "--initial-branch=main");
  git(deployRepoPath, "init", "-q", "--initial-branch=main");
  git(deployRepoPath, "config", "user.name", "Test");
  git(deployRepoPath, "config", "user.email", "test@example.invalid");
  git(deployRepoPath, "config", "core.autocrlf", "false");
  git(deployRepoPath, "config", "commit.gpgsign", "false");
  git(deployRepoPath, "remote", "add", "origin", remote);
  return { remote, config: { hugoProjectPath, deployRepoPath, buildCommand: `"${shim}"` } };
}

async function open(window: Page) {
  await window.getByRole("button", { name: "发布", exact: true }).click();
  return window.getByRole("dialog", { name: "发布", exact: true });
}

test.afterEach(() => {
  dirs.splice(0).forEach(removeDir);
});

test("PUB-02 资料源格式异常不能退回纯文库发布", async () => {
  const vault = source();
  writeVaultFile(vault, ".solobase/format.json", "{}");
  const data = makeDataDir(vault);
  dirs.push(data);
  const { app, window } = await launch(data);
  try {
    const panel = await open(window);
    await expect(panel).toContainText("格式记录");
    await expect(panel.getByRole("button", { name: "开始发布" })).toBeDisabled();
  } finally {
    await app.close();
  }
});

test("PUB-02 发布配置不完整时仍可查阅各栏公开数及只读示例，能直达站点发布设置", async () => {
  const data = makeDataDir(source());
  dirs.push(data);
  const { app, window } = await launch(data);
  try {
    const panel = await open(window);
    await expect(panel.locator(".stages")).toContainText("私有检查");
    await expect(panel.getByRole("button", { name: "检查公开范围" })).toBeDisabled();
    await expect(panel.getByRole("checkbox", { name: "知识库" })).toBeChecked();
    await expect(panel).toContainText(/公开 \d+.*私有 1/);
    await panel.getByRole("button", { name: "查看只读站点示例" }).click();
    const preview = window.getByRole("dialog", { name: "只读站点示例" });
    await expect(preview.locator("iframe")).toHaveAttribute("sandbox", "");
    await expect(preview.frameLocator("iframe").locator("body")).toContainText("Skills");
    await preview.locator(".el-dialog__headerbtn").click();
    await panel.getByRole("button", { name: "设置站点发布" }).click();
    await expect(window.getByRole("dialog", { name: "设置", exact: true }).getByLabel("构建命令")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("PUB-02 六栏默认全选，单栏可查看清单也可直接发布，沿用任务状态和命令日志", async () => {
  test.setTimeout(100_000);
  const { remote, config } = settings();
  const vault = source();
  const data = makeDataDir(vault, config);
  dirs.push(data);
  const { app, window } = await launch(data);
  try {
    const panel = await open(window);
    const check = panel.getByRole("button", { name: "检查公开范围" });
    for (const name of libraries) {
      const option = panel.getByRole("checkbox", { name });
      await expect(option).toBeChecked();
      await panel.getByText(name, { exact: true }).click();
    }
    await expect(check).toBeDisabled();
    await panel.getByText("知识库", { exact: true }).click();
    await check.click();
    await expect(panel.getByRole("button", { name: "开始发布" })).toBeEnabled({ timeout: 20000 });
    await expect(panel).toContainText("本次更新");
    await expect(panel).toContainText("沿用上版");
    await expect(panel).toContainText("强制撤下");
    await expect(panel).toContainText("最终公开");
    await expect(panel).toContainText("发布示例");
    await expect(panel).not.toContainText("私有笔记");
    await expect(panel).toContainText("main");
    await expect(panel.locator(".paths")).toContainText(remote);
    await panel.getByRole("button", { name: "调整栏目" }).click();
    await expect(check).toBeEnabled();
    await panel.getByRole("button", { name: "开始发布" }).click({ timeout: 20000 });
    await expect(panel).toContainText("已推送，待核实", { timeout: 45000 });
    expect(remoteHead(remote)).toMatch(/^docs: update /);
    await expect(panel.locator(".log-view")).toContainText("git push");
    await expect(check).toBeEnabled();
    await panel.locator(".el-dialog__headerbtn").click();
    await treeItem(window, "发布示例").click();
    await window.locator(".inspector-dock").getByText("属性", { exact: true }).click();
    await window.locator(".properties .el-switch").last().click();
    await expect(treeItem(window, "发布示例").locator(".tree-lock")).toBeVisible();
    await expect((await open(window)).locator(".log-view")).toContainText("git push");
    await panel.getByText("知识库", { exact: true }).click();
    await check.click();
    await expect(panel).toContainText("强制撤下（1）", { timeout: 20000 });
    await expect(panel).toContainText("计划内移除");
    await expect(panel).toContainText("index.html");
  } finally {
    await app.close();
  }
});

test("PUB-02 上版记录缺失时明确切换至全站更新，取消清理不改部署仓库", async () => {
  const { config, remote } = settings();
  const dest = config.deployRepoPath;
  const old = "docs/former/index.html";
  mkdirSync(path.dirname(path.join(dest, old)), { recursive: true });
  writeFileSync(path.join(dest, old), "曾经公开的页面");
  git(dest, "add", old);
  git(dest, "commit", "-q", "-m", "old");
  git(dest, "push", "-q", "-u", "origin", "main");
  const data = makeDataDir(source(), config);
  dirs.push(data);
  const { app, window } = await launch(data);
  try {
    const panel = await open(window);
    await panel.getByText("知识库", { exact: true }).click();
    await panel.getByRole("button", { name: "检查公开范围" }).click();
    await expect(panel).toContainText("上版部署文件", { timeout: 20000 });
    await expect(panel.getByRole("button", { name: "开始发布" })).toHaveCount(0);
    await panel.getByRole("button", { name: "切换至全站更新" }).click();
    await expect(panel).toContainText("计划外残留", { timeout: 20000 });
    await expect(panel).toContainText("发布示例");
    await panel.getByRole("button", { name: "删除旧文件后重新发布" }).click();
    const confirm = window.getByRole("dialog", { name: "删除旧文件" });
    await expect(confirm).toContainText(old);
    await expect(confirm).toContainText("Git 历史");
    await confirm.getByRole("button", { name: "取消" }).click();
    await expect(confirm).toBeHidden();
    expect(existsSync(path.join(dest, old))).toBe(true);
    expect(remoteHead(remote)).toBe("old");
  } finally {
    await app.close();
  }
});
