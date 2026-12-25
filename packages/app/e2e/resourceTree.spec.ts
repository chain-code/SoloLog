import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { resizeWindow, treeItem } from "./ui.ts";

test("WS-07 开源收藏手动收起当前目录后展开其他分支，不连带打开原目录", async () => {
  const vault = makeFixtureVault();
  mkdirSync(vault + "/.solobase");
  mkdirSync(vault + "/bookmarks");
  writeVaultFile(vault, ".solobase/format.json", JSON.stringify({ version: 1, sourceId: randomUUID() }));
  for (const [folder, title] of [["编程", "语言教程"], ["算法/入门", "并查集"]]) {
    const id = randomUUID();
    const bookmark = {
      title, kind: "link", url: "https://example.org/" + id, name: "example.org", description: title,
      repoId: null, stars: 0, forks: 0, language: "", license: "", pushedAt: "", fetchedAt: "", note: "",
    };
    writeVaultFile(vault, "bookmarks/" + id + ".json", JSON.stringify({ folder, private: false, bookmark }));
  }
  const data = makeDataDir(vault);
  const { app, window: page, errors } = await launch(data);
  const row = (name: string) => page.locator(`[data-folder="${name}"]`);
  const arrow = (name: string) => row(name).locator("..").locator(".el-tree-node__expand-icon");
  const leaf = (name: string) => treeItem(page, name);
  try {
    await resizeWindow(app, page, 1400, 900);
    await page.getByRole("button", { name: "开源收藏", exact: true }).click();
    await row("编程").click();
    await expect(leaf("语言教程")).toBeVisible();
    await arrow("编程").click();
    await expect(leaf("语言教程")).toBeHidden();
    await arrow("算法").click();
    await expect(row("算法/入门")).toBeVisible();
    await expect(leaf("语言教程")).toBeHidden();
    await expect(page.locator(".sb-bookmark")).toHaveCount(1);
    await expect(page.locator(".sb-bookmark")).toContainText("语言教程");
    await arrow("算法/入门").click();
    await expect(leaf("并查集")).toBeVisible();
    await arrow("算法").click();
    await expect(row("算法/入门")).toBeHidden();
    await arrow("算法").click();
    await expect(leaf("并查集")).toBeVisible();
    await page.locator(".sb-bookmark").click();
    await expect(leaf("语言教程")).toBeVisible();
    await expect(leaf("并查集")).toBeVisible();
    await arrow("算法").click();
    await expect(row("算法/入门")).toBeHidden();
    await arrow("编程").click();
    await expect(leaf("语言教程")).toBeHidden();
    await page.getByRole("button", { name: "后退", exact: true }).click();
    await expect(page.locator(".sb-bookmark")).toHaveCount(1);
    await expect(leaf("语言教程")).toBeHidden();
    await expect(leaf("并查集")).toBeVisible();
    await row("编程").click();
    await expect(leaf("语言教程")).toBeVisible();
    await page.getByRole("button", { name: "前进", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "原链接" })).toBeVisible();
    await expect(leaf("语言教程")).toBeHidden();
    await expect(row("算法/入门")).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});
