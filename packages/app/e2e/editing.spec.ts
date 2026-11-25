import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, editStatus, enterEditMode, treeItem, typeAtEnd } from "./ui.ts";

const cleanup: string[] = [];

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

/** 建临时仓库、启动应用；extra 是另外放进仓库的文件（只给这一个测试用） */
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

const OTHER = "docs/示例 demo/other.md";

test("E-1～E-5 编辑、保存、重置；E-3 front matter 原样保留", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect(editStatus(window)).toHaveText("只读");

    await enterEditMode(window);
    await expect(editStatus(window)).toHaveText("编辑");
    await typeAtEnd(window, "加了一句。");
    await expect(editStatus(window)).toHaveText("未保存");

    await window.keyboard.press(process.platform === "darwin" ? "Meta+S" : "Control+S");
    await expect(window.locator(".message-bar")).toContainText("文章已保存");
    await expect(editStatus(window)).toHaveText("编辑");
    const saved = readVaultFile(vault, OTHER);
    expect(saved.startsWith("---\ntitle: 另一篇文章\nweight: 2\n---\n")).toBe(true);
    expect(saved).toContain("加了一句。");

    // E-5 重置修改
    await typeAtEnd(window, "这句不要。");
    await expect(editStatus(window)).toHaveText("未保存");
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).toHaveText("编辑");
    await expect(window.locator(".reader")).not.toContainText("这句不要。");

    // E-1 切回阅读：只读
    await window.locator(".mode-switch").getByText("阅读", { exact: true }).click();
    await expect(editStatus(window)).toHaveText("只读");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("E-4 有未保存修改时换文章先问；取消就留在原地", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await typeAtEnd(window, "没保存的字。");
    await treeItem(window, "图片与图表").click();
    const dialog = window.locator(".el-message-box");
    await expect(dialog).toContainText("当前有未保存修改，继续将丢失这些修改。是否继续？");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect(editStatus(window)).toHaveText("未保存");

    await treeItem(window, "图片与图表").click();
    await window.locator(".el-message-box").getByRole("button", { name: "继续" }).click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
  } finally {
    await app.close();
  }
});

test("E-7 属性：改标题只改 front matter 里那一行，目录树跟着变", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await window.locator(".inspector-dock").getByText("属性", { exact: true }).click();
    const titleInput = window.locator(".properties").getByLabel("标题");
    await titleInput.fill("改过的标题");
    await titleInput.press("Enter");
    await expect(treeItem(window, "改过的标题")).toBeVisible();
    expect(readVaultFile(vault, OTHER)).toBe("---\ntitle: 改过的标题\nweight: 2\n---\n\n## 另一篇的小节\n\n这是另一篇。\n");

    // E-8 私有：写 draft: true
    // ElSwitch 的 role=switch 在一个隐藏的 input 上，点开关本身
    await window.locator(".properties .el-switch").last().click();
    await expect(window.locator(".message-bar")).toContainText("已设为私有");
    expect(readVaultFile(vault, OTHER)).toContain("draft: true");
    await expect(treeItem(window, "改过的标题").locator(".tree-lock")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("L-7 新建文章：按模板生成，建好后打开", async () => {
  const { app, window, vault } = await start();
  try {
    await enterEditMode(window);
    const section = treeItem(window, "第二个目录");
    await section.hover();
    await section.getByRole("button", { name: "新建文章" }).click();
    const prompt = window.locator(".el-message-box");
    await expect(prompt).toContainText("在「第二个目录」目录下新建文章");
    await prompt.locator("input").fill("我的 新文章");
    await prompt.getByRole("button", { name: "确定" }).click();
    await expect(articleTitle(window)).toHaveText("我的-新文章");
    await expect(window.locator(".message-bar")).toContainText("文章创建成功");
    expect(readVaultFile(vault, "docs/second/我的-新文章.md")).toContain('title: "我的-新文章"');
  } finally {
    await app.close();
  }
});

test("L-9 把文章拖到别的目录上移动", async () => {
  const { app, window, vault } = await start();
  try {
    await enterEditMode(window);
    // 「第二个目录」默认是收起的，先展开
    await treeItem(window, "第二个目录").click();
    await treeItem(window, "第二个目录里的笔记").dragTo(treeItem(window, "示例目录"));
    await expect(window.locator(".message-bar")).toContainText("文章移动成功");
    expect(existsSync(path.join(vault, "docs", "示例 demo", "note.md"))).toBe(true);
    expect(existsSync(path.join(vault, "docs", "second", "note.md"))).toBe(false);
  } finally {
    await app.close();
  }
});

test("K-3 外面改了正在看的文章：没改过就重新载入；改过就弹冲突窗口（E-6）", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(window.locator(".reader")).toContainText("这是另一篇。");
    writeVaultFile(vault, OTHER, "---\ntitle: 另一篇文章\nweight: 2\n---\n\n外面改的第一版。\n");
    await expect(window.locator(".message-bar")).toContainText("文章已在外部更新，已重新载入");
    await expect(window.locator(".reader")).toContainText("外面改的第一版。");

    await enterEditMode(window);
    await typeAtEnd(window, "我在应用里改的。");
    writeVaultFile(vault, OTHER, "---\ntitle: 另一篇文章\nweight: 2\n---\n\n外面改的第二版。\n");
    const conflict = window.getByRole("dialog", { name: "保存冲突" });
    await expect(conflict).toContainText("这篇文章在外部被改过");
    await conflict.getByRole("button", { name: "放弃我的修改" }).click();
    await expect(window.locator(".reader")).toContainText("外面改的第二版。");
    await expect(editStatus(window)).toHaveText("编辑");
  } finally {
    await app.close();
  }
});

test("E-10 粘贴图片：存进文章所在目录的 assets/，正文里是相对路径", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await window.locator(".reader .ProseMirror").click();
    await window.keyboard.press("Control+End");
    await window.locator(".reader .ProseMirror").evaluate((element) => {
      const png = Uint8Array.from(
        atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
        (char) => char.charCodeAt(0),
      );
      const transfer = new DataTransfer();
      transfer.items.add(new File([png], "截图.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    });
    // 正文里先有占位，图片存进仓库以后才换成图片地址：等文件出来，再一直保存到文件里有图片地址为止
    const assets = path.join(vault, "docs", "示例 demo", "assets");
    await expect.poll(() => readdirSync(assets).filter((name) => name.startsWith("other-")).length).toBe(1);
    const save = process.platform === "darwin" ? "Meta+S" : "Control+S";
    await expect
      .poll(async () => {
        await window.keyboard.press(save);
        return readVaultFile(vault, OTHER);
      })
      .toMatch(/!\[[^\]]*\]\(assets\/other-\d+\.png\)/);
    await expect(editStatus(window)).toHaveText("编辑");
    const saved = readVaultFile(vault, OTHER);
    const match = /!\[[^\]]*\]\((assets\/other-\d+\.png)\)/.exec(saved);
    expect(existsSync(path.join(vault, "docs", "示例 demo", ...(match?.[1] ?? "").split("/")))).toBe(true);
  } finally {
    await app.close();
  }
});

test("E-1 Marko 2.0 的源码模式（Ctrl+/）、专注模式（F8）、打字机模式（F9）不开：源码模式不管只读", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await window.locator(".reader .ProseMirror").click();
    const modes = () =>
      window.evaluate(() => {
        const editor = (document.querySelector(".reader .ProseMirror") as HTMLElement & { editor?: { storage: { marko: Record<string, unknown> } } }).editor;
        const marko = editor?.storage.marko ?? {};
        return { source: marko.sourceMode, focus: marko.focusMode, typewriter: marko.typewriterMode };
      });
    for (const key of [`${process.platform === "darwin" ? "Meta" : "Control"}+/`, "F8", "F9"]) {
      await window.keyboard.press(key);
    }
    expect(await modes()).toEqual({ source: false, focus: false, typewriter: false });
    await expect(window.locator(".reader .md-source-mode")).toHaveCount(0);
    await expect(window.locator(".reader .ProseMirror")).toBeVisible();
    await expect(editStatus(window)).toHaveText("编辑");
  } finally {
    await app.close();
  }
});

test("E-2 E-3 文件里本来就写着「## 1\\.」的标题：打开、进编辑模式都不算改过；改了别处保存，它原样留着", async () => {
  const { app, window, vault, errors } = await start({
    "docs/示例 demo/dots.md": ["---", "title: 带序号的标题", "weight: 4", "---", "", "## 1\\. 第一节", "", "正文。", ""].join("\n"),
  });
  try {
    await treeItem(window, "带序号的标题").click();
    await expect(articleTitle(window)).toHaveText("带序号的标题");
    await expect(editStatus(window)).toHaveText("只读");
    await enterEditMode(window);
    await expect(editStatus(window)).toHaveText("编辑");
    // 保存时不再把 ## 1\. 规整成 ## 1.（E-3）：正文按编辑器给的原样写
    await typeAtEnd(window, "新加的一句。");
    await expect(editStatus(window)).toHaveText("未保存");
    await window.getByRole("button", { name: "保存" }).click();
    await expect(window.locator(".message-bar")).toContainText("文章已保存");
    await expect(editStatus(window)).toHaveText("编辑");
    const saved = readVaultFile(vault, "docs/示例 demo/dots.md");
    expect(saved).toContain("## 1\\. 第一节");
    expect(saved).toContain("新加的一句。");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("U-6 焦点在属性的输入框里也能 Ctrl+S 保存", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await typeAtEnd(window, "新加的一句。");
    await expect(editStatus(window)).toHaveText("未保存");
    await window.locator(".inspector-dock").getByText("属性", { exact: true }).click();
    await window.locator(".properties").getByLabel("标题").click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+S" : "Control+S");
    await expect(window.locator(".message-bar")).toContainText("文章已保存");
    expect(readVaultFile(vault, OTHER)).toContain("新加的一句。");
  } finally {
    await app.close();
  }
});

test("U-6 焦点在正文里时，和编辑器冲突的快捷键以编辑器为准：Ctrl+E 不切回阅读；焦点在别处时照常切换", async () => {
  const { app, window } = await start();
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  try {
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await expect(editStatus(window)).toHaveText("编辑");
    await window.locator(".reader .ProseMirror").click();
    await window.keyboard.press(`${mod}+E`);
    // 还在编辑模式、焦点还在正文里：接着打字就是未保存
    await window.keyboard.type("x");
    await expect(editStatus(window)).toHaveText("未保存");
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).toHaveText("编辑");
    await window.locator(".toolbar .title").click();
    await window.keyboard.press(`${mod}+E`);
    await expect(editStatus(window)).toHaveText("只读");
  } finally {
    await app.close();
  }
});

test("E-1 切回阅读模式时，新建文章的窗口关掉", async () => {
  const { app, window } = await start();
  try {
    await enterEditMode(window);
    const section = treeItem(window, "第二个目录");
    await section.hover();
    await section.getByRole("button", { name: "新建文章" }).click();
    const prompt = window.locator(".el-message-box");
    await expect(prompt).toBeVisible();
    await prompt.locator("input").click();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+E" : "Control+E");
    await expect(prompt).toBeHidden();
    await expect(editStatus(window)).toHaveText("只读");
  } finally {
    await app.close();
  }
});
