import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, editBody, openSettings, paletteInput, resizeWindow, treeItem } from "./ui.ts";

/** 界面框架：目录树的分层（L-1）、布局（U-1）、工具栏（U-2）、消息（U-3）、对话框（U-4）、窄窗口（U-5） */
const cleanup: string[] = [];
const mod = process.platform === "darwin" ? "Meta" : "Control";

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

async function start(extra: Record<string, string> = {}) {
  const vault = makeFixtureVault();
  for (const [relative, content] of Object.entries(extra)) {
    mkdirSync(path.join(vault, ...relative.split("/").slice(0, -1)), { recursive: true });
    writeVaultFile(vault, relative, content);
  }
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const launched = await launch(dataDir);
  return { vault, dataDir, ...launched };
}

async function widthOf(locator: Locator): Promise<number> {
  return Math.round((await locator.boundingBox())?.width ?? -1);
}

/** 拖一条能拖的边：左边栏的在前，右边栏的在后 */
async function dragBar(window: Page, side: "sidebar" | "inspector", toX: number): Promise<void> {
  const bar = window.locator(".el-splitter-bar__dragger-horizontal").nth(side === "sidebar" ? 0 : 1);
  const box = await bar.boundingBox();
  if (!box) {
    throw new Error("没找到能拖的边");
  }
  const y = box.y + box.height / 2;
  await window.mouse.move(box.x + box.width / 2, y);
  await window.mouse.down();
  await window.mouse.move(toX, y, { steps: 8 });
  await window.mouse.up();
}

const LONG_TITLE = "标题特别特别长的一篇文章，左边栏里一行怎么也放不下，要显示成省略号";

test("L-1 目录树分层：每深一层往里缩进一格、有参考线；第一层的目录加粗；放不下的标题显示省略号，鼠标停上去显示全名", async () => {
  const { app, window, errors } = await start({
    "docs/示例 demo/二级/_index.md": "---\ntitle: 二级目录\nbookFlatSection: true\n---\n",
    "docs/示例 demo/二级/long.md": `---\ntitle: ${LONG_TITLE}\n---\n\n正文\n`,
    "docs/示例 demo/二级/三级/_index.md": "---\ntitle: 三级目录\nbookFlatSection: true\n---\n",
    "docs/示例 demo/二级/三级/deep.md": "---\ntitle: 最里面的文章\n---\n\n正文\n",
  });
  try {
    await expect(treeItem(window, "最里面的文章")).toBeVisible();
    const rows = ["示例目录", "二级目录", "三级目录", "最里面的文章"].map((title) => treeItem(window, title));
    const left = async (row: Locator) => Math.round((await row.locator(".tree-icon").boundingBox())?.x ?? -1);
    const [first = 0, second = 0, third = 0, fourth = 0] = await Promise.all(rows.map(left));
    expect([second - first, third - second, fourth - third]).toEqual([16, 16, 16]);
    // 同一层的文章和目录对齐
    expect(await left(treeItem(window, "另一篇文章"))).toBe(second);
    // 参考线：第几层就有几条减一；第二层那条对着第一层的箭头
    const guides = await Promise.all(rows.map((row) => row.locator(".tree-guide").count()));
    expect(guides).toEqual([0, 1, 2, 3]);
    const arrow = await treeItem(window, "示例目录").locator(".el-tree-node__expand-icon").boundingBox();
    const guide = await treeItem(window, "二级目录").locator(".tree-guide").boundingBox();
    expect(Math.abs((arrow?.x ?? 0) + (arrow?.width ?? 0) / 2 - (guide?.x ?? 0))).toBeLessThan(1.5);
    // 只有第一层的目录加粗
    await expect(treeItem(window, "示例目录")).toHaveCSS("font-weight", "600");
    await expect(treeItem(window, "二级目录")).not.toHaveCSS("font-weight", "600");
    await expect(treeItem(window, "私有笔记")).not.toHaveCSS("font-weight", "600");
    // 放不下：一行，省略号，全名在提示里
    const label = treeItem(window, LONG_TITLE).locator(".tree-label");
    expect(await label.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await expect(label).toHaveCSS("text-overflow", "ellipsis");
    await expect(label).toHaveAttribute("title", LONG_TITLE);
    expect(await treeItem(window, LONG_TITLE).evaluate((element) => element.clientHeight)).toBe(28);
    // 知识库名称：在首页时高亮，点它回首页；上层目录有「包含当前文章」的样式
    await expect(window.locator(".vault-name")).toHaveClass(/\bactive\b/);
    await treeItem(window, "最里面的文章").click();
    await expect(articleTitle(window)).toHaveText("最里面的文章");
    await expect(window.locator(".vault-name")).not.toHaveClass(/\bactive\b/);
    await expect(window.locator(".sidebar-dock .el-tree-node.contains-active")).toHaveCount(3);
    await expect(window.locator(".toolbar .subtitle")).toHaveText("示例目录 / 二级目录 / 三级目录");
    await window.locator(".vault-name").click();
    await expect(window.locator(".toolbar .title")).toHaveText("首页");
    await expect(window.locator(".vault-name")).toHaveClass(/\bactive\b/);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("U-1 拖边改左右边栏的宽窄：左边栏 200～380、右边栏 200～600，重启后还是这么宽；窗口变窄先让边栏变窄，变宽了还原", async () => {
  const { app, window, dataDir } = await start();
  const sidebar = window.locator(".sidebar-dock");
  const inspector = window.locator(".inspector-dock");
  try {
    await resizeWindow(app, window, 1300, 800);
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect.poll(() => widthOf(sidebar)).toBe(260);
    await expect.poll(() => widthOf(inspector)).toBe(280);
    await dragBar(window, "sidebar", 320);
    await expect.poll(() => widthOf(sidebar)).toBe(320);
    // 只动了这一边
    await expect.poll(() => widthOf(inspector)).toBe(280);
    await dragBar(window, "inspector", 1300 - 340);
    await expect.poll(() => widthOf(inspector)).toBe(340);
    await expect.poll(() => widthOf(sidebar)).toBe(320);
    // 拖不出范围：左边栏 200～380，右边栏 200～600
    await dragBar(window, "sidebar", 60);
    await expect.poll(() => widthOf(sidebar)).toBe(200);
    await dragBar(window, "inspector", 60);
    await expect.poll(() => widthOf(inspector)).toBe(600);
    await dragBar(window, "inspector", 1290);
    await expect.poll(() => widthOf(inspector)).toBe(200);
    await dragBar(window, "sidebar", 900);
    await expect.poll(() => widthOf(sidebar)).toBe(380);
    // 正文区至少留 400：左边栏 380 时右边栏最宽 1300 - 380 - 400
    await dragBar(window, "inspector", 60);
    await expect.poll(() => widthOf(inspector)).toBe(520);
    await dragBar(window, "inspector", 1300 - 340);
    await expect.poll(() => widthOf(inspector)).toBe(340);

    // 窗口变窄：边栏让出来，正文区至少 400；变宽了还原，边栏不跟着变大
    await resizeWindow(app, window, 960, 800);
    await expect.poll(async () => (await widthOf(sidebar)) + (await widthOf(inspector)) + (await widthOf(window.locator(".content")))).toBe(960);
    expect(await widthOf(window.locator(".content"))).toBeGreaterThanOrEqual(400);
    await resizeWindow(app, window, 1400, 800);
    await expect.poll(() => widthOf(sidebar)).toBe(380);
    await expect.poll(() => widthOf(inspector)).toBe(340);

    // 收起再展开：宽度还在
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).click();
    await expect(sidebar).toHaveCount(0);
    await expect.poll(() => widthOf(inspector)).toBe(340);
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).click();
    await expect.poll(() => widthOf(sidebar)).toBe(380);
    await window.getByRole("button", { name: "显示 / 隐藏右边栏" }).click();
    await expect(inspector).toHaveCount(0);
    await expect.poll(() => widthOf(sidebar)).toBe(380);
  } finally {
    await app.close();
  }
  const second = await launch(dataDir);
  try {
    await resizeWindow(second.app, second.window, 1300, 800);
    await expect.poll(() => widthOf(second.window.locator(".sidebar-dock"))).toBe(380);
    await expect(second.window.locator(".inspector-dock")).toHaveCount(0);
    await second.window.getByRole("button", { name: "显示 / 隐藏右边栏" }).click();
    await expect.poll(() => widthOf(second.window.locator(".inspector-dock"))).toBe(340);
  } finally {
    await second.app.close();
  }
});

test("U-2 工具栏：命令面板、设置直接在上面，没有「更多」；按钮的提示写着快捷键，不可用的写原因；标题下面是所在目录", async () => {
  const { app, window, errors } = await start();
  try {
    const toolbar = window.locator(".toolbar");
    await expect(toolbar.locator(".title")).toHaveText("首页");
    await expect(toolbar.locator(".subtitle")).toHaveText("Soulmate");
    const names = await toolbar.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    expect(names).toEqual(["后退", "前进", "上传", "发布", "重新加载", "命令面板", "设置", "显示 / 隐藏右边栏"]);
    await expect(window.getByRole("button", { name: "更多" })).toHaveCount(0);
    // J-5：没有任务在跑时不显示状态
    await expect(toolbar.locator(".job-status")).toHaveCount(0);
    // 左边栏的开关在它自己的右上角；收起以后在工具栏最左边
    const toggle = window.getByRole("button", { name: "显示 / 隐藏左边栏" });
    await expect(window.locator(".sidebar-dock").getByRole("button", { name: "显示 / 隐藏左边栏" })).toBeVisible();
    await toggle.click();
    await expect(toolbar.getByRole("button").first()).toHaveAttribute("aria-label", "显示 / 隐藏左边栏");
    await toggle.click();
    await expect(window.locator(".sidebar-dock")).toBeVisible();

    const tip = window.locator(".el-popper.is-dark:visible");
    await toolbar.getByRole("button", { name: "设置", exact: true }).hover();
    await expect(tip).toHaveText(process.platform === "darwin" ? "设置（⌘,）" : "设置（Ctrl+,）");
    await toolbar.locator(".toolbar-button-wrap", { has: window.getByRole("button", { name: "前进" }) }).hover();
    await expect(tip).toHaveText("没有可以前进的页面");

    await toolbar.getByRole("button", { name: "命令面板" }).click();
    await expect(paletteInput(window)).toBeFocused();
    await window.keyboard.press("Escape");
    await expect(paletteInput(window)).toBeHidden();
    const dialog = await openSettings(window);
    await dialog.getByRole("button", { name: "关闭设置" }).click();
    await expect(dialog).toBeHidden();
    await window.keyboard.press(`${mod}+Comma`);
    await expect(dialog).toBeVisible();
    // U-4：点遮罩、按 Esc 都能关
    await window.mouse.click(20, 400);
    await expect(dialog).toBeHidden();
    await openSettings(window);
    await window.keyboard.press("Escape");
    await expect(dialog).toBeHidden();

    await treeItem(window, "私有笔记").click();
    await expect(toolbar.locator(".title")).toHaveText("私有笔记");
    await expect(toolbar.locator(".subtitle")).toHaveText("Soulmate");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("S-5 命令面板：不可用的排在后面、写明「现在不可用」和原因；能用方向键选、回车执行", async () => {
  const { app, window } = await start();
  try {
    await expect(window.locator(".toolbar .title")).toHaveText("首页");
    await window.keyboard.press(`${mod}+Shift+P`);
    await expect(paletteInput(window)).toBeFocused();
    const items = window.locator(".palette-list li:visible");
    await expect(items.first()).toBeVisible();
    await expect(window.locator(".palette-list .section-title")).toHaveText(["现在不可用"]);
    const disabled = await items.evaluateAll((list) => list.map((item) => item.querySelector(".item")?.classList.contains("disabled") ?? false));
    expect(disabled.indexOf(true)).toBeGreaterThan(0);
    expect(disabled.slice(disabled.indexOf(true)).every(Boolean)).toBe(true);
    await expect(items.filter({ hasText: "前进" })).toContainText("没有可以前进的页面");
    // 没有遮罩的黑，列表接在输入框下面
    const panel = window.locator(".el-dialog.command-palette");
    await expect(window.locator(".command-palette-overlay")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const box = await panel.boundingBox();
    const last = await items.last().boundingBox();
    const input = await paletteInput(window).boundingBox();
    const listBox = await window.locator(".palette-list").first().boundingBox();
    expect(box && listBox && input && listBox.x >= box.x && listBox.x + listBox.width <= box.x + box.width && listBox.y >= input.y + input.height - 1).toBe(true);
    expect(last).not.toBeNull();
    // 方向键：第二个
    const second = (await items.nth(1).locator(".item-title").textContent()) ?? "";
    await window.keyboard.press("ArrowDown");
    await expect(window.locator(".palette-list li.highlighted .item-title")).toHaveText(second);
    await paletteInput(window).fill("全文搜索");
    await expect(items).toHaveCount(1);
    await window.keyboard.press("Enter");
    await expect(window.getByLabel("全文搜索")).toBeFocused();
  } finally {
    await app.close();
  }
});

test("U-3 消息浮在正文上方，不推动正文；成功的 4 秒后自己收起，失败的一直留着，能关掉，切换文章时清掉", async () => {
  const { app, window } = await start({ "docs/示例 demo/bad.md": "---\ntitle: 打不开的链接\nweight: 4\n---\n\n[没有这篇](nope.md)\n" });
  const message = window.locator(".message-bar");
  try {
    await treeItem(window, "打不开的链接").click();
    await expect(articleTitle(window)).toHaveText("打不开的链接");
    const link = window.locator(".reader a.md-link");
    const top = async () => (await link.boundingBox())?.y;
    // 等正文淡入完再量
    await expect(link).toBeVisible();
    await expect(window.locator(".reader .fade-content-enter-active")).toHaveCount(0);
    const before = await top();
    await window.getByRole("button", { name: "重新加载" }).click();
    await expect(message).toContainText("已重新加载全部文章");
    await expect(message).toHaveClass(/el-alert--success/);
    await expect.poll(top).toBe(before);
    const bar = await message.boundingBox();
    const content = await window.locator(".content").boundingBox();
    expect(bar && content && bar.y > content.y && bar.y < content.y + 30).toBe(true);
    await window.waitForTimeout(2500);
    await expect(message).toBeVisible();
    await expect(message).toHaveCount(0, { timeout: 3000 });

    await link.click();
    await expect(message).toContainText("找不到这篇文章");
    await expect(message).toHaveClass(/el-alert--error/);
    await window.waitForTimeout(5000);
    await expect(message).toBeVisible();
    await message.locator(".el-alert__close-btn").click();
    await expect(message).toHaveCount(0);
    await link.click();
    await expect(message).toBeVisible();
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect(message).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test("U-4 删除的确认：窄的警告框，确认是警示色，默认焦点在「取消」，按 Esc 就是取消", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await treeItem(window, "另一篇文章").getByRole("button", { name: "删除文章" }).click();
    const alert = window.locator(".el-message-box.mac-alert");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveCSS("width", "268px");
    const cancel = alert.getByRole("button", { name: "取消" });
    const confirm = alert.locator(".el-button--danger");
    await expect(cancel).toBeFocused();
    await expect(confirm).toHaveCSS("background-color", "rgb(229, 52, 43)");
    // 竖着排，确认在上、取消在下
    const boxes = [await confirm.boundingBox(), await cancel.boundingBox()];
    expect((boxes[0]?.y ?? 0) + (boxes[0]?.height ?? 0)).toBeLessThanOrEqual(boxes[1]?.y ?? 0);
    await window.keyboard.press("Escape");
    await expect(alert).toBeHidden();
    await expect(treeItem(window, "另一篇文章")).toBeVisible();
  } finally {
    await app.close();
  }
});

test("U-5 窄窗口：工具栏上的按钮都在、看得见；左右边栏从两侧浮出来，点外面、打开文章后收回", async () => {
  const { app, window, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await resizeWindow(app, window, 800, 560);
    await expect(window.locator(".sidebar-dock")).toHaveCount(0);
    await expect(window.locator(".inspector-dock")).toHaveCount(0);
    const buttons = window.locator(".toolbar").getByRole("button");
    await expect(buttons).toHaveCount(9);
    const right = await window.evaluate(() => {
      const overlay = (navigator as Navigator & { windowControlsOverlay?: { visible: boolean; getTitlebarAreaRect(): DOMRect } }).windowControlsOverlay;
      return overlay?.visible ? overlay.getTitlebarAreaRect().right : globalThis.innerWidth;
    });
    const boxes = await buttons.evaluateAll((list) => list.map((button) => button.getBoundingClientRect()).map(({ left, right: end }) => ({ left, right: end })));
    boxes.forEach((box, index) => {
      expect(box.left).toBeGreaterThanOrEqual(index === 0 ? 0 : (boxes[index - 1]?.right ?? 0));
      expect(box.right).toBeLessThanOrEqual(right);
    });
    // 标题还看得见
    expect(await widthOf(window.locator(".toolbar .toolbar-title"))).toBeGreaterThan(80);

    const drawer = window.locator(".sololog-overlay:visible");
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).first().click();
    await expect(drawer.locator(".library")).toBeVisible();
    await window.mouse.click(780, 300);
    await expect(drawer).toHaveCount(0);
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).first().click();
    await drawer.locator(".el-tree-node__content", { hasText: "长文章" }).click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await expect(drawer).toHaveCount(0);
    // R-3 大纲跟着滚只滚大纲栏这一层：抽屉正滑进来时大纲挂上、高亮第一项，外面的遮罩不能被横着滚（抽屉会跳一下）
    await window.evaluate(() => {
      const sample = { maxLeft: 0, done: false };
      Object.assign(globalThis, { overlaySample: sample });
      const tick = (frames: number) => {
        document.querySelectorAll(".el-overlay").forEach((overlay) => {
          sample.maxLeft = Math.max(sample.maxLeft, overlay.scrollLeft);
        });
        if (frames > 0) {
          requestAnimationFrame(() => tick(frames - 1));
        } else {
          sample.done = true;
        }
      };
      tick(90);
    });
    await window.getByRole("button", { name: "显示 / 隐藏右边栏" }).click();
    await expect(drawer.getByRole("tab")).toHaveText(["大纲", "属性", "AI 助手"]);
    await expect(drawer.locator(".el-anchor__link.is-active")).toHaveText("第 1 节");
    const overlaySample = () => window.evaluate(() => (globalThis as unknown as { overlaySample: { maxLeft: number; done: boolean } }).overlaySample);
    await expect.poll(async () => (await overlaySample()).done).toBe(true);
    expect((await overlaySample()).maxLeft).toBe(0);
    await window.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    // 变宽了：边栏回到两侧
    await resizeWindow(app, window, 1200, 700);
    await expect(window.locator(".sidebar-dock")).toBeVisible();
    await expect(window.locator(".inspector-dock")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("E-3 保存状态写在标题下面的小字里；保存时标题不动", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    const title = window.locator(".toolbar .title");
    const before = await title.boundingBox();
    await editBody(window, "prepend", "加一句。");
    await expect(window.locator(".toolbar .subtitle .save-status")).toHaveText("已保存");
    await expect(window.locator(".toolbar .subtitle .folder")).toHaveText("示例目录");
    expect(await title.boundingBox()).toEqual(before);
    await expect(window.locator(".toolbar .save-status")).toHaveCount(0);
  } finally {
    await app.close();
  }
});
