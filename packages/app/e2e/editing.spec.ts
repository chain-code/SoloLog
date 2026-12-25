import { chmodSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, editBody, saveStatus, treeItem, typeAtEnd } from "./ui.ts";

const cleanup: string[] = [];
const mod = process.platform === "darwin" ? "Meta" : "Control";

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
/** 在应用外面改了「另一篇文章」以后文件里的内容（K-3、E-6） */
const EXTERNAL = "---\ntitle: 另一篇文章\nweight: 2\n---\n\n外面改的。\n";
/** 通用规则 3：存不进去时才问的那句 */
const LEAVE = "这篇文章的修改没能保存，继续会丢掉这些修改。是否继续？";

/** 在正文里改一处，马上在应用外面改同一个文件：这边还没存的修改和外面的改动冲突（E-6） */
async function makeConflict(window: Page, vault: string, external = EXTERNAL) {
  await treeItem(window, "另一篇文章").click();
  await expect(window.locator(".reader")).toContainText("这是另一篇。");
  await editBody(window, "prepend", "我在应用里改的。");
  writeVaultFile(vault, OTHER, external);
  const conflict = window.getByRole("dialog", { name: "保存冲突" });
  await expect(conflict).toContainText("这篇文章在外部被改过");
  return conflict;
}

test("E-2 E-3 正文一直可以改，停手 1 秒自动保存：标题后面显示「已保存」，2 秒后消失；front matter 原样保留", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    // U-2：没有阅读 / 编辑切换、保存按钮、重置修改；平时不显示保存状态
    await expect(window.getByText("阅读", { exact: true })).toHaveCount(0);
    await expect(window.getByRole("button", { name: "保存", exact: true })).toHaveCount(0);
    await expect(window.getByRole("button", { name: "重置修改" })).toHaveCount(0);
    await expect(saveStatus(window)).toHaveCount(0);

    await typeAtEnd(window, "加了一句。");
    await expect(saveStatus(window)).toHaveText("已保存");
    const saved = readVaultFile(vault, OTHER);
    expect(saved.startsWith("---\ntitle: 另一篇文章\nweight: 2\n---\n")).toBe(true);
    expect(saved).toContain("加了一句。");
    await expect(saveStatus(window)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("E-3 写不进去：标题右边是红色的「保存失败」，正文上方说明原因、带「重试」，正文不变；能写了点一下就存好", async () => {
  test.skip(process.platform !== "win32", "别的系统上只读的文件照样能被换掉");
  const { app, window, vault } = await start();
  const file = path.join(vault, ...OTHER.split("/"));
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    const before = readVaultFile(vault, OTHER);
    chmodSync(file, 0o444);
    await typeAtEnd(window, "先存不进去的。");
    // 文件被占用时会先重试几秒
    await expect(saveStatus(window)).toHaveText("保存失败", { timeout: 30_000 });
    await expect(saveStatus(window)).toHaveCSS("color", "rgb(196, 34, 26)");
    await expect(window.locator(".message-bar")).toHaveClass(/el-alert--error/);
    await expect(window.locator(".message-bar").getByRole("button", { name: "重试" })).toBeVisible();
    await expect(window.locator(".reader")).toContainText("先存不进去的。");
    expect(readVaultFile(vault, OTHER)).toBe(before);
    chmodSync(file, 0o666);
    await saveStatus(window).click();
    await expect(saveStatus(window)).toHaveText("已保存");
    expect(readVaultFile(vault, OTHER)).toContain("先存不进去的。");
    await expect(window.locator(".message-bar")).toHaveCount(0);
  } finally {
    chmodSync(file, 0o666);
    await app.close();
  }
});

test("U-6 Ctrl+S 立即保存，不等停手 1 秒", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await typeAtEnd(window, "马上存。");
    await window.keyboard.press(`${mod}+S`);
    await expect.poll(() => readVaultFile(vault, OTHER), { timeout: 700 }).toContain("马上存。");
  } finally {
    await app.close();
  }
});

test("U-6 焦点在属性的输入框里也能 Ctrl+S 立即保存", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await window.locator(".inspector-dock").getByText("属性", { exact: true }).click();
    const title = window.locator(".properties").getByLabel("标题");
    await editBody(window, "prepend", "开头加的。");
    await title.click();
    await window.keyboard.press(`${mod}+S`);
    await expect.poll(() => readVaultFile(vault, OTHER), { timeout: 700 }).toContain("开头加的。");
  } finally {
    await app.close();
  }
});

test("E-4 换文章前先存好：还没存的修改先写进文件再换过去，不问", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "prepend", "换走前写的。");
    await treeItem(window, "图片与图表").click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await expect(window.locator(".el-message-box")).toBeHidden();
    expect(readVaultFile(vault, OTHER)).toContain("换走前写的。");
  } finally {
    await app.close();
  }
});

test("E-6 E-4 冲突窗口不选就关掉：不再自动存，点「有冲突」再打开；离开时才问，取消就留在原地、继续就换过去", async () => {
  const { app, window, vault } = await start();
  try {
    const conflict = await makeConflict(window, vault);
    await conflict.locator(".el-dialog__headerbtn").click();
    await expect(conflict).toBeHidden();
    await expect(saveStatus(window)).toHaveText("有冲突");

    // 接着改也不存
    await typeAtEnd(window, "接着改的。");
    await window.waitForTimeout(1500);
    expect(readVaultFile(vault, OTHER)).toBe(EXTERNAL);
    await expect(saveStatus(window)).toHaveText("有冲突");

    // 点「有冲突」重新打开冲突窗口
    await saveStatus(window).click();
    await expect(conflict).toBeVisible();
    await conflict.locator(".el-dialog__headerbtn").click();
    await expect(conflict).toBeHidden();

    // WS-02：换库同样不能绕开离开前保存，取消时仍在当前文章。
    const ask = window.locator(".el-message-box");
    await window.locator(".sb-nav").getByRole("button", { name: "工具库" }).click();
    await expect(ask).toContainText(LEAVE);
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(window.locator(".reader")).toContainText("接着改的。");
    await expect(saveStatus(window)).toHaveText("有冲突");

    // 换文章：存不进去，先问；默认焦点在「取消」上（U-4）
    await treeItem(window, "图片与图表").click();
    await expect(ask).toContainText(LEAVE);
    await expect(ask.getByRole("button", { name: "取消" })).toBeFocused();
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect(saveStatus(window)).toHaveText("有冲突");

    await treeItem(window, "图片与图表").click();
    await window.locator(".el-message-box").getByRole("button", { name: "继续" }).click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await expect(saveStatus(window)).toHaveCount(0);
    expect(readVaultFile(vault, OTHER)).toBe(EXTERNAL);
  } finally {
    await app.close();
  }
});

test("E-6 查看差异：并排显示文件里现在的版本和我的版本，写明哪边是哪个", async () => {
  const { app, window, vault } = await start();
  try {
    const conflict = await makeConflict(window, vault);
    await conflict.getByRole("button", { name: "查看差异" }).click();
    await expect(conflict.locator(".diff-labels")).toContainText("文件里现在的版本");
    await expect(conflict.locator(".diff-labels")).toContainText("我的版本");
    const sides = conflict.locator(".d2h-file-side-diff");
    await expect(sides).toHaveCount(2);
    await expect(sides.nth(0)).toContainText("外面改的。");
    await expect(sides.nth(1)).toContainText("我在应用里改的。");
    // 不显示 diff2html 的文件头（里面是两个版本的名字和一个没意义的 RENAMED）
    await expect(conflict.locator(".d2h-file-header")).toBeHidden();
    await conflict.getByRole("button", { name: "收起差异" }).click();
    await expect(sides).toHaveCount(0);
    await conflict.getByRole("button", { name: "放弃我的修改" }).click();
    await expect(conflict).toBeHidden();
  } finally {
    await app.close();
  }
});

test("E-6 用我的版本覆盖：按我的正文写进文件，front matter 用文件里现在的", async () => {
  const { app, window, vault } = await start();
  try {
    const conflict = await makeConflict(window, vault, "---\ntitle: 外面改的标题\nweight: 2\n---\n\n外面改的。\n");
    await conflict.getByRole("button", { name: "用我的版本覆盖" }).click();
    await expect(conflict).toBeHidden();
    await expect(saveStatus(window)).toHaveText("已保存");
    const saved = readVaultFile(vault, OTHER);
    expect(saved.startsWith("---\ntitle: 外面改的标题\nweight: 2\n---\n")).toBe(true);
    expect(saved).toContain("我在应用里改的。");
    expect(saved).not.toContain("外面改的。");
  } finally {
    await app.close();
  }
});

test("E-4 关窗口、退出应用：还没存的先存好再关", async () => {
  const { app, window, vault } = await start();
  await treeItem(window, "另一篇文章").click();
  await editBody(window, "prepend", "关窗口前写的。");
  await app.close();
  expect(readVaultFile(vault, OTHER)).toContain("关窗口前写的。");
});

test("E-4 关窗口时存不进去：在应用里问（不弹系统对话框），取消就不关，继续才关", async () => {
  const { app, window, vault } = await start();
  let closed = false;
  try {
    const conflict = await makeConflict(window, vault);
    await conflict.locator(".el-dialog__headerbtn").click();
    await expect(saveStatus(window)).toHaveText("有冲突");
    const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());

    await closeWindow();
    const ask = window.locator(".el-message-box");
    await expect(ask).toContainText(LEAVE);
    await ask.getByRole("button", { name: "取消" }).click();
    await expect(ask).toBeHidden();
    await expect(articleTitle(window)).toHaveText("另一篇文章");

    await closeWindow();
    await expect(ask).toContainText(LEAVE);
    await Promise.all([app.waitForEvent("close"), ask.getByRole("button", { name: "继续" }).click().catch(() => undefined)]);
    closed = true;
    expect(readVaultFile(vault, OTHER)).toBe(EXTERNAL);
  } finally {
    if (!closed) {
      await app.close();
    }
  }
});

test("E-7 属性：不分模式随时可改；改标题只改 front matter 里那一行，目录树跟着变", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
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

test("E-7 正文自动保存，不动属性里正在填的标题", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await window.locator(".inspector-dock").getByRole("tab", { name: "属性" }).click();
    const titleInput = window.locator(".properties").getByLabel("标题");
    await expect(titleInput).toHaveValue("另一篇文章");
    await editBody(window, "prepend", "刚改的正文。");
    await titleInput.fill("新的标题");
    await expect.poll(() => readVaultFile(vault, OTHER)).toContain("刚改的正文。");
    await expect(saveStatus(window)).toHaveText("已保存");
    await expect(titleInput).toHaveValue("新的标题");
    await titleInput.press("Enter");
    await expect(treeItem(window, "新的标题")).toBeVisible();
    expect(readVaultFile(vault, OTHER)).toContain("title: 新的标题");
    expect(readVaultFile(vault, OTHER)).toContain("刚改的正文。");
  } finally {
    await app.close();
  }
});

test("L-9 拖文章：按 Esc 取消、拖到正文区松开都不移动，目录树还原", async () => {
  const { app, window, vault } = await start();
  try {
    await treeItem(window, "第二个目录").click();
    const note = treeItem(window, "第二个目录里的笔记");
    await expect(note).toBeVisible();
    const overSection = async () => {
      // 展开目录有动画：等这一行停下再拖
      await note.hover();
      await window.waitForTimeout(400);
      await note.hover();
      await window.mouse.down();
      const box = await treeItem(window, "示例目录").boundingBox();
      const x = (box?.x ?? 0) + 60;
      const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
      await window.mouse.move(x, y, { steps: 10 });
      await window.mouse.move(x + 2, y);
      await expect(window.locator(".sidebar-dock .el-tree-node.is-drop-inner")).toHaveCount(1);
    };
    // 拖到正文区松开
    await overSection();
    await window.mouse.move(700, 400, { steps: 8 });
    await window.mouse.up();
    await window.waitForTimeout(500);
    expect(existsSync(path.join(vault, "docs", "second", "note.md"))).toBe(true);
    expect(existsSync(path.join(vault, "docs", "示例 demo", "note.md"))).toBe(false);
    await expect(note).toBeVisible();
    await expect(window.locator(".sidebar-dock .el-tree-node:has(> .el-tree-node__content .tree-label:text-is('第二个目录')) .tree-label", { hasText: "第二个目录里的笔记" })).toBeVisible();
    // 按 Esc 取消
    await overSection();
    await window.keyboard.press("Escape");
    await window.mouse.up();
    await window.waitForTimeout(500);
    expect(existsSync(path.join(vault, "docs", "second", "note.md"))).toBe(true);
    expect(existsSync(path.join(vault, "docs", "示例 demo", "note.md"))).toBe(false);
    await expect(note).toBeVisible();
  } finally {
    await app.close();
  }
});

test("L-7 新建文章：目录行＋直接在该目录按模板生成，建好后打开", async () => {
  const { app, window, vault } = await start();
  try {
    await expect(treeItem(window, "图片与图表")).toBeVisible();
    const section = treeItem(window, "第二个目录");
    const plus = section.getByRole("button", { name: "在「第二个目录」中新建" });
    await expect(plus).toBeVisible();
    await plus.click();
    const menu = window.locator(".folder-menu:visible");
    await expect(menu.getByRole("button")).toHaveCount(2);
    await expect(menu.getByRole("combobox")).toHaveCount(0);
    await menu.getByRole("button", { name: "新建文章" }).click();
    await expect(menu.getByRole("combobox")).toHaveCount(0);
    await menu.getByRole("textbox", {name:"文章标题"}).fill("我的 新文章");
    await menu.getByRole("button", { name: "创建" }).click();
    await expect(articleTitle(window)).toHaveText("我的-新文章");
    await expect(window.locator(".message-bar")).toContainText("文章创建成功");
    expect(readVaultFile(vault, "docs/second/我的-新文章.md")).toContain('title: "我的-新文章"');
    await window.getByRole("button",{name:"新建到指定目录"}).click();
    await expect(menu.getByRole("combobox",{name:"新建位置"})).toBeVisible();
    const selectedFolder = menu.locator(".el-select__wrapper");
    await expect(selectedFolder).toContainText("第二个目录");
    await selectedFolder.click();
    const root = window.getByRole("option",{name:"知识库 · 根目录"});
    await expect(root).toBeVisible();
    await root.click();
    await expect(menu.getByRole("button",{name:"新建文章"})).toBeDisabled();
    await expect(menu.getByRole("button",{name:"新建目录"})).toBeEnabled();
  } finally {
    await app.close();
  }
});

test("L-9 把文章拖到别的目录上移动", async () => {
  const { app, window, vault } = await start();
  try {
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

test("K-3 外面删了正在看的文章：没改过就返回知识库；正在改的接着保存会重新创建它，私有不丢", async () => {
  const { app, window, vault } = await start();
  const secret = path.join(vault, "docs", "secret.md");
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    rmSync(path.join(vault, ...OTHER.split("/")));
    await expect(window.locator(".message-bar")).toContainText("文章已在外部被删除或移走，已返回知识库");
    await expect(treeItem(window, "另一篇文章")).toHaveCount(0);

    await treeItem(window, "私有笔记").click();
    await expect(articleTitle(window)).toHaveText("私有笔记");
    await editBody(window, "prepend", "删的时候正在改。");
    rmSync(secret);
    await expect.poll(() => (existsSync(secret) ? readVaultFile(vault, "docs/secret.md") : "")).toContain("删的时候正在改。");
    expect(readVaultFile(vault, "docs/secret.md")).toContain("draft: true");
    await expect(treeItem(window, "私有笔记")).toBeVisible();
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

    await typeAtEnd(window, "我在应用里改的。");
    writeVaultFile(vault, OTHER, "---\ntitle: 另一篇文章\nweight: 2\n---\n\n外面改的第二版。\n");
    const conflict = window.getByRole("dialog", { name: "保存冲突" });
    await expect(conflict).toContainText("这篇文章在外部被改过");
    await conflict.getByRole("button", { name: "放弃我的修改" }).click();
    await expect(window.locator(".reader")).toContainText("外面改的第二版。");
    await expect(saveStatus(window)).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("E-2 Marko 2.0 的源码模式（Ctrl+/）、专注模式（F8）、打字机模式（F9）不开", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await window.locator(".reader .ProseMirror").click();
    const modes = () =>
      window.evaluate(() => {
        const editor = (document.querySelector(".reader .ProseMirror") as HTMLElement & { editor?: { storage: { marko: Record<string, unknown> } } }).editor;
        const marko = editor?.storage.marko ?? {};
        return { source: marko.sourceMode, focus: marko.focusMode, typewriter: marko.typewriterMode };
      });
    for (const key of [`${mod}+/`, "F8", "F9"]) {
      await window.keyboard.press(key);
    }
    expect(await modes()).toEqual({ source: false, focus: false, typewriter: false });
    await expect(window.locator(".reader .md-source-mode")).toHaveCount(0);
    await expect(window.locator(".reader .ProseMirror")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("E-2 E-3 文件里本来就写着「## 1\\.」的标题：打开不算改过、不写文件；改了别处自动保存，它原样留着", async () => {
  const DOTS = "docs/示例 demo/dots.md";
  const original = ["---", "title: 带序号的标题", "weight: 4", "---", "", "## 1\\. 第一节", "", "正文。", ""].join("\n");
  const { app, window, vault, errors } = await start({ [DOTS]: original });
  try {
    await treeItem(window, "带序号的标题").click();
    await expect(articleTitle(window)).toHaveText("带序号的标题");
    // 过了停手的 1 秒也不写：打开不算改过
    await window.waitForTimeout(1500);
    await expect(saveStatus(window)).toHaveCount(0);
    expect(readVaultFile(vault, DOTS)).toBe(original);
    // 保存时不再把 ## 1\. 规整成 ## 1.（E-3）：正文按编辑器给的原样写
    await typeAtEnd(window, "新加的一句。");
    await expect.poll(() => readVaultFile(vault, DOTS)).toContain("新加的一句。");
    expect(readVaultFile(vault, DOTS)).toContain("## 1\\. 第一节");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("E-12 关于本站在外层编辑 Markdown，正文与原文件同步，不改动历史首页", async () => {
  const { app, window, vault } = await start();
  try {
    const home = readVaultFile(vault, "_index.md");
    await expect(treeItem(window, "图片与图表")).toBeVisible();
    await expect(treeItem(window, "关于")).toHaveCount(0);
    await window.locator(".sb-nav").getByRole("button", {name:"关于本站"}).click();
    await expect(window.locator(".reader")).toContainText("联系方式");
    await window.getByRole("button",{name:"Markdown",exact:true}).click();
    await window.getByRole("textbox",{name:"关于本站 Markdown"}).fill("## 自由发挥\n\n**联系我**");
    await expect.poll(() => readVaultFile(vault, "docs/about/_index.md")).toContain("**联系我**");
    await window.getByRole("button",{name:"正文",exact:true}).click();
    await expect(window.locator(".reader")).toContainText("联系我");
    expect(readVaultFile(vault, "_index.md")).toBe(home);
    expect(readVaultFile(vault, "docs/about/_index.md").startsWith("---\ntitle: 关于\nspecial: true\nweight: 9\n---\n")).toBe(true);
  } finally {
    await app.close();
  }
});

test("U-6 Ctrl+E 留给正文编辑器（应用不占用）：焦点在正文里、在别处按了，正文都照样可以改", async () => {
  const { app, window, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    const body = window.locator(".reader .ProseMirror");
    await body.click();
    await window.keyboard.press(`${mod}+E`);
    await expect(body).toHaveAttribute("contenteditable", "true");
    await window.locator(".toolbar .title").click();
    await window.keyboard.press(`${mod}+E`);
    await expect(body).toHaveAttribute("contenteditable", "true");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
