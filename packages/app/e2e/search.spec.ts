import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, paletteInput } from "./ui.ts";

const cleanup: string[] = [];
const mod = process.platform === "darwin" ? "Meta" : "Control";

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

async function start(extra: Record<string, string> = {}) {
  const vault = makeFixtureVault();
  for (const [relative, content] of Object.entries(extra)) {
    writeVaultFile(vault, relative, content);
  }
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const launched = await launch(dataDir);
  return { vault, ...launched };
}

test("S-1 全文搜索：Ctrl+Shift+F 打开搜索页签，结果有标题、目录、高亮的上下文，点了打开文章", async () => {
  const { app, window } = await start();
  try {
    await expect(articleTitle(window)).toBeVisible();
    await window.keyboard.press(`${mod}+Shift+F`);
    const input = window.getByLabel("全文搜索");
    await expect(input).toBeFocused();
    await input.fill("这是另一篇");
    const hit = window.locator(".search-panel .hit").first();
    await expect(hit.locator(".hit-title")).toHaveText("另一篇文章");
    await expect(hit.locator(".hit-folder")).toHaveText("示例目录");
    await expect(hit.locator("mark").first()).toBeVisible();
    await hit.locator(".hit-title").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");

    await input.fill("没有这个词组合起来的文章");
    await expect(window.locator(".search-panel")).toContainText("没有找到相关文章");
  } finally {
    await app.close();
  }
});

test("S-1 点结果里的小节：打开文章并滚到那个小节，地址里记下锚点", async () => {
  const sections = Array.from({ length: 20 }, (_, index) =>
    [`## 第 ${index + 1} 节`, "", ...Array.from({ length: 6 }, () => "填充的正文，把文章撑长。"), index === 17 ? "\n只有这里有的独特词组。" : ""].join("\n"),
  );
  const { app, window } = await start({
    "docs/示例 demo/sections.md": ["---", "title: 分节文章", "weight: 8", "---", "", ...sections].join("\n\n"),
  });
  try {
    await expect(articleTitle(window)).toBeVisible();
    await window.keyboard.press(`${mod}+Shift+F`);
    await window.getByLabel("全文搜索").fill("独特词组");
    const section = window.locator(".search-panel .hit-section", { hasText: "第 18 节" });
    await expect(section).toBeVisible();
    await section.click();
    await expect(articleTitle(window)).toHaveText("分节文章");
    await expect(window.locator(".reader h2", { hasText: "第 18 节" })).toBeInViewport();
    expect(await window.locator(".content-scroll").evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
    await expect
      .poll(() => window.evaluate(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("anchor")))
      .toBe("第-18-节");
  } finally {
    await app.close();
  }
});

test("S-5 命令面板：列出操作，输入过滤，回车执行", async () => {
  const { app, window } = await start();
  try {
    await expect(articleTitle(window)).toBeVisible();
    await window.keyboard.press(`${mod}+Shift+P`);
    const input = paletteInput(window);
    await expect(input).toBeFocused();
    await input.fill("设置");
    await expect(window.locator(".el-autocomplete-suggestion li").first()).toContainText("设置");
    await input.press("Enter");
    await expect(window.getByRole("dialog", { name: "设置" })).toBeVisible();
  } finally {
    await app.close();
  }
});

test("S-1 刚打完字马上回车：打开的是按新的字搜到的，不是上一次列表里的", async () => {
  const { app, window } = await start();
  try {
    await window.locator(".sidebar-dock .el-tree-node__content", { hasText: "图片与图表" }).click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await window.keyboard.press(`${mod}+Shift+F`);
    const input = window.getByLabel("全文搜索");
    await input.fill("这是另一篇");
    await expect(window.locator(".search-panel .hit").first().locator(".hit-title")).toHaveText("另一篇文章");
    await input.fill("填充的正文");
    await input.press("Enter");
    await expect(articleTitle(window)).toHaveText("长文章");
  } finally {
    await app.close();
  }
});

test("U-6 命令面板按一次 Esc 就关；焦点在正文里时 Ctrl+Shift+F、Ctrl+Shift+P 照样是应用的操作", async () => {
  const { app, window } = await start();
  try {
    await window.locator(".sidebar-dock .el-tree-node__content", { hasText: "另一篇文章" }).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    // 关掉的那个对话框的下拉列表还留在页面上（隐藏着），只找看得见的
    const suggestion = window.locator(".el-autocomplete-suggestion li:visible").first();
    await window.keyboard.press(`${mod}+Shift+P`);
    await expect(suggestion).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(paletteInput(window)).toBeHidden();

    await window.locator(".reader .ProseMirror").click();
    await window.keyboard.press(`${mod}+Shift+F`);
    await expect(window.getByLabel("全文搜索")).toBeFocused();
    await window.locator(".reader .ProseMirror").click();
    await window.keyboard.press(`${mod}+Shift+P`);
    await expect(paletteInput(window)).toBeFocused();
  } finally {
    await app.close();
  }
});

test("S-5 命令面板里的「新建文章」：在当前文章所在的目录里新建；首页上是灰的、写明原因（通用规则 10：不分模式）", async () => {
  const { app, window } = await start();
  try {
    await window.getByRole("button", {name:"首页", exact:true}).click();
    await expect(window.locator(".toolbar .title")).toHaveText("首页");
    await window.keyboard.press(`${mod}+Shift+P`);
    const palette = paletteInput(window);
    await expect(palette).toBeFocused();
    await palette.fill("新建文章");
    await expect(window.locator(".el-autocomplete-suggestion li:visible").first()).toContainText("根层不能建文章");
    await window.keyboard.press("Escape");
    await window.getByRole("button", {name:"知识库", exact:true}).click();
    await window.locator(".sidebar-dock .el-tree-node__content", { hasText: "另一篇文章" }).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await window.keyboard.press(`${mod}+Shift+P`);
    await expect(palette).toBeFocused();
    await palette.fill("新建文章");
    await palette.press("Enter");
    const prompt = window.locator(".el-message-box");
    await expect(prompt).toContainText("在「示例目录」目录下新建文章");
  } finally {
    await app.close();
  }
});

test("U-5 窄窗口：在搜索抽屉里点了结果（哪怕是正在看的这篇），抽屉收回", async () => {
  const { app, window } = await start();
  try {
    await window.locator(".sidebar-dock .el-tree-node__content", { hasText: "长文章" }).click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await app.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      win?.unmaximize();
      win?.setSize(820, 700);
    });
    await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBeLessThan(900);
    // 等界面换成窄窗口的布局（左边栏收进抽屉）再按
    await expect(window.locator(".sidebar-dock")).toHaveCount(0);
    await window.keyboard.press(`${mod}+Shift+F`);
    const drawer = window.locator(".sololog-overlay .search-panel");
    await expect(drawer).toBeVisible();
    await drawer.getByLabel("全文搜索").fill("填充的正文");
    const hit = drawer.locator(".hit").first();
    await expect(hit.locator(".hit-title")).toHaveText("长文章");
    await hit.locator(".hit-section").first().click();
    await expect(drawer).toBeHidden();
  } finally {
    await app.close();
  }
});

test("C-1 换内容仓库：新仓库的索引建好之前，搜索页签不再列着旧仓库的结果", async () => {
  const { app, window } = await start();
  const other = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-other-"));
  cleanup.push(other);
  writeFileSync(path.join(other, "_index.md"), "---\ntitle: 新仓库\n---\n\n新仓库的首页\n");
  for (let index = 0; index < 400; index += 1) {
    const file = path.join(other, "docs", `d${index % 20}`, `n${index}.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\ntitle: 新仓库第 ${index} 篇\n---\n\n${"新仓库里的内容，让索引多建一会儿。".repeat(200)}\n`);
  }
  try {
    await expect(articleTitle(window)).toBeVisible();
    await window.keyboard.press(`${mod}+Shift+F`);
    await window.getByLabel("全文搜索").fill("只给自己看");
    await expect(window.locator(".search-panel .hit .hit-title").first()).toHaveText("私有笔记");

    await window.keyboard.press(`${mod}+Comma`);
    const dialog = window.getByRole("dialog", { name: "设置" });
    await dialog.getByPlaceholder("例如：D:\\document").fill(other);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(window.locator(".message-bar")).toContainText("已切换内容仓库");
    await expect(window.locator(".search-panel .hit .hit-title", { hasText: "私有笔记" })).toHaveCount(0);
  } finally {
    await app.close();
  }
});
