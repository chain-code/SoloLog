import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { openOriginals, articleTitle, editBody, openSettings, paletteInput, reloadLibrary, resizeWindow, treeItem } from "./ui.ts";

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

test("WS-01 WS-02 WS-05 WS-07 shell home 六库导航与卡片对齐、知识库首篇、推荐与空库，不写入新目录", async () => {
  const { app, window, vault, errors } = await start();
  try {
    const primary = window.locator(".sb-nav");
    const libraries = ["知识库", "开源收藏", "工具库", "Skills", "Agents", "工作流"];
    await resizeWindow(app, window, 1440, 920);
    await expect(primary.locator(".sb-link")).toHaveText(["首页", "收集箱", "个人记忆", ...libraries.slice(0,3), "能力库", "本机项目", "关于本站", "MCP 服务", "设置"]);
    const offsets = await primary.locator(".sb-link").evaluateAll(items => items.map(item => item.querySelector("svg")?.getBoundingClientRect().left));
    expect(new Set(offsets).size).toBe(1);
    const projects = primary.getByRole("button", { name: "本机项目", exact: true });
    await projects.click();
    await expect(projects).toHaveAttribute("aria-expanded", "false");
    await expect(primary.getByRole("button", { name: "接入本机项目" })).toBeVisible();
    await projects.click();
    await expect(projects).toHaveAttribute("aria-expanded", "true");
    await primary.getByRole("button", { name: "首页", exact: true }).click();
    const home = window.locator(".sb-home");
    await expect(home.getByRole("heading", { name: "我的资料" })).toBeVisible();
    await expect(home.locator(".sb-card b")).toHaveText(libraries);
    const cards = await home.locator(".sb-card").evaluateAll(items => items.map(el => {
      const { x, width, height } = el.getBoundingClientRect();
      return [x, width, height];
    }));
    expect(cards.slice(0, 3)).toEqual(cards.slice(3));
    await expect(home.locator(".sb-search")).toHaveCSS("height", "48px");
    await expect(home).not.toContainText("继续整理");
    await expect(home.locator(".sb-recommend b")).toHaveText("图片与图表");
    await home.locator(".sb-search").click();
    await expect(window.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
    await window.keyboard.press("Escape");
    await home.locator(".sb-recommend").click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    for (const width of [1440, 1024, 900, 899]) {
      await resizeWindow(app, window, width, 780);
      if (width < 900) {
        await expect(primary).toHaveCount(0);
      } else {
        await expect.poll(() => widthOf(primary)).toBe(width === 1440 ? 222 : 200);
      }
      await expect.poll(() => widthOf(window.locator(".content"))).toBeGreaterThanOrEqual(400);
    }
    await resizeWindow(app, window, 1440, 920);
    await window.getByRole("button", { name: "后退" }).click();
    await home.locator(".sb-card").first().click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await expect(window.locator(".reader")).not.toContainText("测试首页的正文");
    expect(readVaultFile(vault, "_index.md")).toContain("测试首页的正文");
    for (const title of libraries.slice(1)) {
      const ability=libraries.slice(3).includes(title);
      if(ability) await openOriginals(window,title);
      else await primary.getByRole("button", { name: title,exact:true }).click();
      await expect(window.locator(".toolbar .title")).toHaveText(title);
      await expect(window.locator(".sidebar-dock").getByLabel("按标题过滤")).toBeVisible();
      await expect(window.locator(".sidebar-dock")).toContainText("暂无资料");
      await expect(window.locator(".reader")).toHaveCount(0);
    }
    expect(readdirSync(vault).sort()).toEqual(["_index.md", "docs"]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("WS-05 WS-06 WS-07 RES-06 local article 跨库切换和重读先保存，搜索定位后可返回原处", async () => {
  const { app, window, vault, errors } = await start({
    "docs/示例 demo/new.md": `---\ntitle: 新文章\n---\n\n${"新文章正文。\n\n".repeat(60)}`,
  });
  try {
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "prepend", "跨库前。");
    await window.locator(".sb-nav").getByRole("button", { name: "工具库" }).click();
    await expect(window.locator(".toolbar .title")).toHaveText("工具库");
    expect(readVaultFile(vault, "docs/示例 demo/other.md")).toContain("跨库前。");
    await window.keyboard.press(`${mod}+K`);
    const query = window.getByRole("textbox", { name: "全局搜索" });
    await query.fill("长文章");
    await expect(window.locator(".palette-list li:visible")).toContainText("示例目录");
    await query.press("Enter");
    await expect(articleTitle(window)).toHaveText("长文章");
    await expect(window.getByRole("progressbar", { name: "阅读进度" })).toHaveAttribute("aria-valuenow", "0");
    await expect(window.locator(".reader .ProseMirror")).toContainText("第 30 节");
    const scroller = window.locator(".content-scroll");
    await scroller.evaluate((element) => element.scrollTo(0, 630));
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(630);
    await window.locator(".sb-nav").getByRole("button", { name: "首页", exact: true }).click();
    await window.getByRole("button", { name: "后退" }).click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(630);
    await editBody(window, "prepend", "重读前。");
    await window.keyboard.press(`${mod}+Shift+P`);
    await paletteInput(window).fill("重新读取全库");
    await paletteInput(window).press("Enter");
    await expect(window.locator(".message-bar")).toContainText("已重新读取");
    await expect(window.locator(".reader")).toContainText("重读前。");
    expect(readVaultFile(vault, "docs/示例 demo/long.md")).toContain("重读前。");
    // 返回工具库后打开另一篇，历史序号相同也不能把旧位置带过来。
    await scroller.evaluate((element) => element.scrollTo(0, 630));
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(630);
    await window.getByRole("button", { name: "后退" }).click();
    await expect(window.locator(".toolbar .title")).toHaveText("工具库");
    await window.keyboard.press(`${mod}+K`);
    await query.fill("新文章");
    await query.press("Enter");
    await expect(window.locator(".reader .ProseMirror")).toContainText("新文章正文。");
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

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
    // 知识库名称只标记当前库；上层目录标记「包含当前文章」。
    await expect(window.locator(".sidebar-dock").getByText("首页")).toHaveCount(0);
    await treeItem(window, "最里面的文章").click();
    await expect(articleTitle(window)).toHaveText("最里面的文章");
    const labelTitle = window.locator(".sidebar-header").getByText("知识库", { exact: true });
    await expect(labelTitle).toBeVisible();
    await expect(window.locator(".sidebar-dock .el-tree-node.contains-active")).toHaveCount(3);
    await expect(window.locator(".toolbar .subtitle")).toHaveText("示例目录 / 二级目录 / 三级目录");
    await labelTitle.click();
    await expect(articleTitle(window)).toHaveText("最里面的文章");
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
    // WS-02：收起一级导航，保留 U-1 的原始测量宽度。
    await window.locator(".sb-nav").getByRole("button", { name: "显示 / 隐藏主导航" }).click();
    await expect(window.locator(".sb-nav")).toBeHidden();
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

test("WS-02 U-2 统一顶栏、左下角设置；按钮提示快捷键和禁用原因，标题下面是所在目录", async () => {
  const { app, window, errors } = await start();
  try {
    const toolbar = window.locator(".toolbar");
    await expect(toolbar.locator(".title")).toHaveText("图片与图表");
    await expect(toolbar.locator(".subtitle")).toHaveText("示例目录");
    await expect(window.locator(".reader").getByRole("button",{name:"版本历史"})).toBeVisible();
    const names = await toolbar.getByRole("button").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label")));
    expect(names).toEqual(["后退", "前进", "全局搜索", "显示 / 隐藏右边栏", "上传", "发布", "AI 助手"]);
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
    await window.locator(".sb-nav").getByRole("button", { name: "设置", exact: true }).hover();
    await expect(tip).toHaveText(process.platform === "darwin" ? "设置（⌘,）" : "设置（Ctrl+,）");
    await toolbar.locator(".toolbar-button-wrap", { has: window.getByRole("button", { name: "前进" }) }).hover();
    await expect(tip).toHaveText("没有可以前进的页面");

    const settings = await openSettings(window);
    await settings.getByRole("button", { name: "命令面板" }).click();
    await expect(settings).toBeHidden();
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
    await expect(window.locator(".toolbar .title")).toHaveText("图片与图表");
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
    await reloadLibrary(window);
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
    const row = treeItem(window, "另一篇文章");
    await row.click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    // 目录展开时行仍会移动。等树的过渡结束，再实际悬停和点击。
    await expect.poll(() => row.evaluate(node => node.closest(".el-tree")?.getAnimations({ subtree: true }).length)).toBe(0);
    const remove = row.getByRole("button", { name: "删除文章" });
    await expect(async () => {
      await row.hover();
      await remove.click({ trial: true, timeout: 800 });
    }).toPass({ timeout: 5000 });
    await remove.click();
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
    await expect(buttons.last()).toHaveAttribute("aria-label", "AI 助手");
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
    const navigation = window.locator(".toolbar").getByRole("button", { name: "显示 / 隐藏主导航" });
    await navigation.click();
    await expect(drawer.locator(".sb-nav")).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
    await expect(navigation).toBeFocused();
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
    await expect(drawer.getByRole("tab")).toHaveText(["大纲", "属性"]);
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
