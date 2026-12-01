import { mkdirSync } from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, bodyLink, editBody, resizeWindow, saveStatus, treeItem } from "./ui.ts";

/** 正文里的链接（R-5）和分列（R-11） */
const cleanup: string[] = [];
const modifier = process.platform === "darwin" ? "Meta" : "Control";

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

const LINKS = "docs/示例 demo/links.md";
const FRONT = "---\ntitle: 链接种类\nweight: 1\n---\n";
/** 各种写法的链接；末尾的标题离开头很远 */
const BODY = [
  "",
  "行内写法：[设计模式](https://example.com/inline)，带样式的：**[粗体里的](https://example.com/bold)**。",
  "",
  "引用式 [引用链接][ref]，尖括号 <https://example.com/auto>，裸网址 https://example.com/bare 后面的字，邮箱 someone@example.com 后面的字。",
  "",
  '网页标签 <a href="https://example.com/html">网页标签链接</a> 后面的字。图片 [![图](assets/pic.svg)](https://example.com/img) 后面的字。',
  "",
  "站内 [另一篇](other.md) 和 [小节](other.md#另一篇的小节)，本文 [跳到末节](#末节)，打不开的 [没有这篇](nope.md)、[没有的标题](#没有)、[站内地址](/docs/x/)。",
  "",
  "- 列表里的 [列表链接](https://example.com/list)",
  "",
  "| 列一 | 列二 |",
  "| --- | --- |",
  "| [表格链接](https://example.com/table) | 字 |",
  "",
  '<div><a href="https://example.com/block">网页块链接</a> 块里的字</div>',
  "",
  "最后一行普通的字。",
  "",
  ...Array.from({ length: 60 }, (_, index) => [`第 ${index + 1} 段占位的文字。`, ""]).flat(),
  "## 末节",
  "",
  "最后一段。",
  "",
  "[ref]: https://example.com/ref",
  "",
].join("\n");

async function start(extra: Record<string, string> = {}) {
  const vault = makeFixtureVault();
  writeVaultFile(vault, LINKS, FRONT + BODY);
  writeVaultFile(vault, "docs/示例 demo/assets/pic.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="#3b98f5"/></svg>');
  for (const [relative, content] of Object.entries(extra)) {
    mkdirSync(path.join(vault, ...relative.split("/").slice(0, -1)), { recursive: true });
    writeVaultFile(vault, relative, content);
  }
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const launched = await launch(dataDir);
  // 系统浏览器换成记下网址（不真的打开）
  const stubbed = await launched.app.evaluate(({ shell }) => {
    const store = globalThis as { opened?: string[] };
    store.opened = [];
    shell.openExternal = async (url: string) => {
      store.opened?.push(url);
    };
    return shell.openExternal.toString().includes("opened");
  });
  expect(stubbed).toBe(true);
  return { vault, ...launched };
}

async function openLinks(window: Page): Promise<void> {
  await treeItem(window, "链接种类").click();
  await expect(articleTitle(window)).toHaveText("链接种类");
  await expect(bodyLink(window, "设计模式")).toBeVisible();
  // 等正文淡入完：还在动的时候 Playwright 会换着位置滚动再试，滚动会收起小窗
  await expect(window.locator(".reader .fade-content-enter-active")).toHaveCount(0);
}

function opened(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);
}

/** 链接的小窗 */
function card(window: Page) {
  return window.locator(".link-card");
}

/** 图片上的链接：点的是图片 */
function imageLink(window: Page) {
  return window.locator('.reader img[alt="图"]');
}

/** 鼠标挪到没有链接的地方，等小窗收起 */
async function rest(window: Page): Promise<void> {
  await window.locator(".toolbar .title").hover();
  await expect(card(window)).toHaveCount(0);
}

/** 停在链接上，等小窗出来 */
async function hoverLink(window: Page, text: string) {
  await rest(window);
  await bodyLink(window, text).hover();
  const view = card(window).getByRole("toolbar", { name: "链接" });
  await expect(view).toBeVisible();
  return view;
}

/** 停在链接上，点小窗里的「编辑」，返回编辑的小窗 */
async function editLink(window: Page, text: string) {
  const view = await hoverLink(window, text);
  await view.getByRole("button", { name: "编辑链接" }).click();
  const form = card(window).getByRole("dialog", { name: "编辑链接" });
  await expect(form).toBeVisible();
  return form;
}

/** 正文里的选区：选中的文字、光标所在的那一段的文字 */
function selection(window: Page): Promise<{ text: string; block: string }> {
  return window.evaluate(() => {
    const editor = (document.querySelector(".reader .ProseMirror") as HTMLElement & {
      editor: { state: { doc: { textBetween(from: number, to: number): string }; selection: { from: number; to: number; $head: { parent: { textContent: string } } } } };
    }).editor;
    const { doc, selection: current } = editor.state;
    return { text: doc.textBetween(current.from, current.to), block: current.$head.parent.textContent };
  });
}

function anchor(window: Page): Promise<string | null> {
  return window.evaluate(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("anchor"));
}

test("R-5 单击就打开网址：行内的、粗体里的、引用式的、尖括号的、裸网址、邮箱、<a> 标签、图片上的、列表和表格里的、HTML 块里的；正文不变，也不展开成源码", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await openLinks(window);
    const links: Array<[string, string]> = [
      ["设计模式", "https://example.com/inline"],
      ["粗体里的", "https://example.com/bold"],
      ["引用链接", "https://example.com/ref"],
      ["https://example.com/auto", "https://example.com/auto"],
      ["https://example.com/bare", "https://example.com/bare"],
      ["someone@example.com", "mailto:someone@example.com"],
      ["网页标签链接", "https://example.com/html"],
      ["列表链接", "https://example.com/list"],
      ["表格链接", "https://example.com/table"],
      ["网页块链接", "https://example.com/block"],
    ];
    for (const [text, url] of links) {
      await rest(window);
      await bodyLink(window, text).click();
      await expect.poll(async () => (await opened(app)).at(-1), text).toBe(url);
    }
    await rest(window);
    await imageLink(window).click();
    await expect.poll(async () => (await opened(app)).at(-1)).toBe("https://example.com/img");
    expect((await opened(app)).length).toBe(links.length + 1);
    // 过了停手的 1 秒：没有要保存的，文件没变；没有哪个链接显示着源码
    await window.waitForTimeout(1500);
    await expect(saveStatus(window)).toHaveCount(0);
    expect(readVaultFile(vault, LINKS)).toBe(FRONT + BODY);
    await expect(window.locator(".reader a.md-link + .md-mark:not(.md-hidden)")).toHaveCount(0);
    await expect(articleTitle(window)).toHaveText("链接种类");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-5 单击打开别的文章（带锚点的定位到那个标题）、滚到本文的标题并记下；打不开的提示原因，不离开这篇", async () => {
  const { app, window } = await start();
  try {
    await openLinks(window);
    await bodyLink(window, "另一篇").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    expect(await anchor(window)).toBeNull();
    await window.goBack();
    await expect(articleTitle(window)).toHaveText("链接种类");
    await bodyLink(window, "小节").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect.poll(() => anchor(window)).toBe("另一篇的小节");
    await window.goBack();
    await expect(articleTitle(window)).toHaveText("链接种类");

    // 打不开的：提示原因，地址不变
    const before = await window.evaluate(() => location.hash);
    for (const [text, reason] of [
      ["没有这篇", "找不到这篇文章：示例 demo/nope.md"],
      ["没有的标题", "文中没有这个标题"],
      ["站内地址", "链接地址无效，无法打开"],
    ] as const) {
      await rest(window);
      await bodyLink(window, text).click();
      await expect(window.locator(".message-bar")).toContainText(reason);
      expect(await window.evaluate(() => location.hash)).toBe(before);
    }
    expect(await opened(app)).toEqual([]);

    // 本文锚点：平滑滚到末节，地址里记下
    const scroller = window.locator(".content-scroll");
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
    await rest(window);
    await bodyLink(window, "跳到末节").click();
    await expect.poll(() => anchor(window)).toBe("末节");
    await expect(window.locator(".reader h2", { hasText: "末节" })).toBeInViewport();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
  } finally {
    await app.close();
  }
});

test("R-5 不误开：从链接上拖是选中文字；Shift+单击扩展选区；Alt+单击、光标已经在链接里时单击都不打开；Ctrl（⌘）+单击一直能打开", async () => {
  const { app, window, vault } = await start();
  try {
    await openLinks(window);
    const link = bodyLink(window, "设计模式");
    // 从链接上开始拖：选中文字
    const box = await link.boundingBox();
    if (!box) {
      throw new Error("没量到链接的位置");
    }
    await window.mouse.move(box.x + 8, box.y + box.height / 2);
    await window.mouse.down();
    await window.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 6 });
    await window.mouse.up();
    expect((await selection(window)).text.length).toBeGreaterThan(0);
    // 正选中文字时不出小窗
    await window.waitForTimeout(600);
    await expect(card(window)).toHaveCount(0);

    // Shift+单击：从最后一行扩展到链接
    await editBody(window, "cursor", "最后一行普通的字。");
    await link.click({ modifiers: ["Shift"] });
    await expect.poll(async () => (await selection(window)).text.length).toBeGreaterThan(50);

    // Alt+单击：光标放进去，显示源码
    await editBody(window, "cursor", "最后一行普通的字。");
    await rest(window);
    await link.click({ modifiers: ["Alt"] });
    await expect(window.locator(".reader p", { hasText: "行内写法" }).locator(".md-mark:not(.md-hidden)").first()).toBeVisible();
    expect((await selection(window)).block).toContain("行内写法");

    // 光标已经在里面：单击只放光标（隔一会儿，不然算双击）
    await rest(window);
    await window.waitForTimeout(600);
    await link.click();
    await window.waitForTimeout(300);
    expect(await opened(app)).toEqual([]);
    expect(await link.evaluate((element) => getComputedStyle(element).cursor)).toBe("text");
    // 按着 Ctrl（⌘）就打开
    await rest(window);
    await window.waitForTimeout(600);
    await link.click({ modifiers: [modifier] });
    await expect.poll(() => opened(app)).toEqual(["https://example.com/inline"]);

    // 光标在别处时 Ctrl（⌘）+单击也是打开，只打开一次
    await editBody(window, "cursor", "最后一行普通的字。");
    await rest(window);
    expect(await bodyLink(window, "粗体里的").evaluate((element) => getComputedStyle(element).cursor)).toBe("pointer");
    await bodyLink(window, "粗体里的").click({ modifiers: [modifier] });
    await expect.poll(() => opened(app)).toEqual(["https://example.com/inline", "https://example.com/bold"]);
    // 中键不打开
    await rest(window);
    await bodyLink(window, "列表链接").click({ button: "middle" });
    await window.waitForTimeout(300);
    expect(await opened(app)).toHaveLength(2);
    expect(readVaultFile(vault, LINKS)).toBe(FRONT + BODY);
  } finally {
    await app.close();
  }
});

test("R-5 文章开头就是链接：刚打开时光标默认挨着它，正文没有焦点，单击照样打开，再点还打开", async () => {
  const first = "docs/示例 demo/first.md";
  const text = "---\ntitle: 开头是链接\nweight: 2\n---\n\n[开头的](https://example.com/first) 后面的字\n";
  const { app, window, vault } = await start({ [first]: text });
  try {
    await treeItem(window, "开头是链接").click();
    await expect(articleTitle(window)).toHaveText("开头是链接");
    for (const times of [1, 2]) {
      await rest(window);
      await window.waitForTimeout(600);
      await bodyLink(window, "开头的").click();
      await expect.poll(() => opened(app)).toHaveLength(times);
      expect(await window.evaluate(() => document.activeElement?.closest(".ProseMirror") === null)).toBe(true);
    }
    expect(readVaultFile(vault, first)).toBe(text);
  } finally {
    await app.close();
  }
});

test("R-5 方向键移进链接：显示源码，直接改，自动保存", async () => {
  const { app, window, vault } = await start();
  try {
    await openLinks(window);
    await editBody(window, "cursor", "行内写法：");
    await window.keyboard.press("ArrowRight");
    await expect(window.locator(".reader p", { hasText: "行内写法" }).locator(".md-mark:not(.md-hidden)").first()).toBeVisible();
    await window.keyboard.type("新");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("[新设计模式](https://example.com/inline)");
    expect(await opened(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-5 小窗：停一会儿才出来，写着指到哪，点它打开、能复制地址；打不开的标红写原因；鼠标移开、滚动、打字、按 Esc 收起", async () => {
  const { app, window, errors } = await start();
  try {
    await openLinks(window);
    // 只是经过：不出来
    await bodyLink(window, "设计模式").hover();
    await window.waitForTimeout(100);
    await rest(window);
    await window.waitForTimeout(500);
    await expect(card(window)).toHaveCount(0);

    const target = card(window).locator(".link-target");
    for (const [text, label] of [
      ["设计模式", "example.com/inline"],
      ["someone@example.com", "someone@example.com"],
      ["另一篇", "另一篇文章"],
      ["小节", "另一篇文章 › 另一篇的小节"],
      ["跳到末节", "本文：末节"],
      ["网页标签链接", "example.com/html"],
      ["网页块链接", "example.com/block"],
    ] as const) {
      await hoverLink(window, text);
      await expect(target, text).toHaveText(label);
      await expect(target).not.toHaveClass(/\bbad\b/);
    }
    for (const [text, reason] of [
      ["没有这篇", "找不到这篇文章：示例 demo/nope.md"],
      ["没有的标题", "文中没有这个标题"],
      ["站内地址", "链接地址无效，无法打开"],
    ] as const) {
      await hoverLink(window, text);
      await expect(target, text).toHaveText(reason);
      await expect(target).toHaveClass(/\bbad\b/);
      await expect(target).toHaveCSS("color", "rgb(196, 34, 26)");
    }
    await rest(window);
    await imageLink(window).hover();
    await expect(target).toHaveText("example.com/img");

    // 移到小窗上不收；复制地址；点地址打开
    const view = await hoverLink(window, "设计模式");
    await view.getByRole("button", { name: "复制地址" }).click();
    await expect(view.getByRole("button", { name: "已复制" })).toBeVisible();
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe("https://example.com/inline");
    await window.waitForTimeout(600);
    await target.click();
    await expect.poll(() => opened(app)).toEqual(["https://example.com/inline"]);
    await expect(card(window)).toHaveCount(0);

    // 按 Esc、滚动、打字收起
    await hoverLink(window, "设计模式");
    await window.keyboard.press("Escape");
    await expect(card(window)).toHaveCount(0);
    await hoverLink(window, "设计模式");
    await window.mouse.wheel(0, 60);
    await expect(card(window)).toHaveCount(0);
    await window.locator(".content-scroll").evaluate((element) => element.scrollTo(0, 0));
    await editBody(window, "cursor", "最后一行普通的字。");
    await hoverLink(window, "设计模式");
    await window.keyboard.type("加");
    await expect(card(window)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-5 在小窗里改：行内链接改文字、地址，按标准的写法写回文件；去掉链接只留文字；裸网址、尖括号的只有地址；取消不改", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await openLinks(window);
    // 改文字和地址：先取消一次
    let form = await editLink(window, "设计模式");
    await expect(form.getByLabel("文字")).toHaveValue("设计模式");
    await expect(form.getByLabel("地址")).toHaveValue("https://example.com/inline");
    await expect(form.getByLabel("地址")).toBeFocused();
    await form.getByLabel("文字").fill("不要的");
    await form.getByRole("button", { name: "取消" }).click();
    await expect(card(window)).toHaveCount(0);

    form = await editLink(window, "设计模式");
    await form.getByLabel("文字").fill("设计 [模式");
    await form.getByLabel("地址").fill("other page.md");
    await form.getByRole("button", { name: "完成" }).click();
    await expect(card(window)).toHaveCount(0);
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("行内写法：[设计 \\[模式](<other page.md>)，带样式的");
    // 没填地址时「完成」是灰的
    form = await editLink(window, "粗体里的");
    await form.getByLabel("地址").fill("  ");
    await expect(form.getByRole("button", { name: "完成" })).toBeDisabled();
    // 回车就是「完成」
    await form.getByLabel("地址").fill("https://example.com/bold2");
    await form.getByLabel("地址").press("Enter");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("**[粗体里的](https://example.com/bold2)**");

    // 去掉链接：只留文字
    form = await editLink(window, "列表链接");
    await form.getByRole("button", { name: "去掉链接" }).click();
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("- 列表里的 列表链接\n");

    // 裸网址、尖括号的：只有地址
    form = await editLink(window, "https://example.com/bare");
    await expect(form.getByLabel("文字")).toHaveCount(0);
    await expect(form.getByRole("button", { name: "去掉链接" })).toHaveCount(0);
    await form.getByLabel("地址").fill("https://example.com/bare2");
    await form.getByLabel("地址").press("Enter");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("裸网址 https://example.com/bare2 后面的字");
    form = await editLink(window, "https://example.com/auto");
    await form.getByLabel("地址").fill("https://example.com/auto2");
    await form.getByLabel("地址").press("Enter");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("尖括号 <https://example.com/auto2>，");

    // 表格里的：竖线转义，不会多出一格
    form = await editLink(window, "表格链接");
    await form.getByLabel("文字").fill("表格|链接");
    await form.getByRole("button", { name: "完成" }).click();
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("[表格\\|链接](https://example.com/table)");
    await expect(window.locator(".reader table td")).toHaveCount(2);

    // 撤销照常：退回一步
    await window.keyboard.press(`${modifier}+Z`);
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("[表格链接](https://example.com/table)");
    expect(readVaultFile(vault, LINKS).startsWith(FRONT)).toBe(true);
    expect(await opened(app)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-5 引用式的、<a href> 标签、HTML 块里的点「编辑」：光标放进去或者打开它的源码", async () => {
  const { app, window, vault } = await start();
  try {
    await openLinks(window);
    let view = await hoverLink(window, "引用链接");
    await view.getByRole("button", { name: "编辑链接" }).click();
    await expect(card(window)).toHaveCount(0);
    await expect(window.locator(".reader .ProseMirror")).toBeFocused();
    expect((await selection(window)).block).toContain("引用式");
    await window.keyboard.type("新");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain("[新引用链接][ref]");

    view = await hoverLink(window, "网页标签链接");
    await view.getByRole("button", { name: "编辑链接" }).click();
    expect((await selection(window)).block).toContain("网页标签");
    await window.keyboard.type("新");
    await expect.poll(() => readVaultFile(vault, LINKS)).toContain('<a href="https://example.com/html">新网页标签链接</a>');

    view = await hoverLink(window, "网页块链接");
    await view.getByRole("button", { name: "编辑链接" }).click();
    await expect(window.locator(".reader .cm-content", { hasText: "https://example.com/block" })).toBeVisible();
  } finally {
    await app.close();
  }
});

const FAVORITES = "docs/fav/_index.md";
const FAVORITES_TEXT = [
  "---",
  "title: 收藏",
  "special: true",
  "weight: 8",
  "---",
  "",
  "这里收集一些链接。",
  "",
  '{{% columns ratio="1:2:1" %}}',
  "",
  "- ### 图书 {anchor=false}",
  "",
  "  - [甲](https://example.com/1)",
  "  - [乙](https://example.com/2)",
  "",
  "- ### 工具 {anchor=false}",
  "",
  "  - [丙](https://example.com/3)",
  "",
  "- ### 其他 {anchor=false}",
  "",
  "  - [丁](https://example.com/4)",
  "",
  "{{% /columns %}}",
  "",
  "后面的正文。",
  "",
].join("\n");

test("R-11 R-7 分列：成对的 columns 之间的列表排成几列，按比例分宽；短代码的两行、标题的属性平时不显示；文件不变", async () => {
  const { app, window, vault, errors } = await start({ [FAVORITES]: FAVORITES_TEXT });
  try {
    await treeItem(window, "收藏").click();
    const columns = window.locator(".reader .book-columns > li");
    await expect(columns).toHaveCount(3);
    const boxes = async () =>
      columns.evaluateAll((items) => items.map((item) => item.getBoundingClientRect()).map(({ left, top, width }) => ({ left, top, width })));
    const [first, second, third] = await boxes();
    if (!first || !second || !third) {
      throw new Error("没量到三列");
    }
    expect([second.top, third.top]).toEqual([first.top, first.top]);
    expect(first.left < second.left && second.left < third.left).toBe(true);
    expect(second.width / first.width).toBeGreaterThan(1.9);
    expect(Math.abs(first.width - third.width)).toBeLessThan(1);
    // 特殊目录页放宽（R-7）；默认的窗口开着右边栏也不横向滚动
    await expect(window.locator(".inspector-dock")).toBeVisible();
    expect(await window.locator(".content-scroll").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);

    // 标题照博客的样子：不加粗、没有属性；链接没有下划线
    const heading = columns.first().locator("h3");
    await expect(heading).toHaveCSS("font-weight", "400");
    await expect(heading.locator(".book-attr")).toBeHidden();
    const link = columns.first().locator("a", { hasText: "甲" });
    await expect(link).toHaveCSS("text-decoration-line", "none");
    await link.hover();
    await expect(link).toHaveCSS("text-decoration-line", "underline");
    // 短代码的两行看不见，占的地方不变
    const shortcodes = window.locator(".reader .book-shortcode");
    await expect(shortcodes).toHaveCount(2);
    await expect(shortcodes.first()).toHaveCSS("color", "rgba(0, 0, 0, 0)");
    const height = (await shortcodes.first().boundingBox())?.height;

    // 光标移到那一行：显示出来，内容不跳；移开又不显示
    await editBody(window, "cursor", "columns ratio");
    await expect(shortcodes.first()).toHaveClass(/\bactive\b/);
    await expect(shortcodes.first()).toContainText('{{% columns ratio="1:2:1" %}}', { useInnerText: true });
    expect((await shortcodes.first().boundingBox())?.height).toBe(height);
    await editBody(window, "cursor", "后面的正文");
    await expect(shortcodes.first()).not.toHaveClass(/\bactive\b/);
    // 光标移到标题末尾：属性显示出来
    await editBody(window, "cursor", "{anchor=false}");
    await expect(heading).toContainText("图书 {anchor=false}");
    await expect(heading.locator(".book-attr")).toHaveCount(0);

    // 只看不改：文件一个字都不变
    await window.waitForTimeout(1500);
    expect(readVaultFile(vault, FAVORITES)).toBe(FAVORITES_TEXT);
    // 列里的链接单击打开（R-5）
    await rest(window);
    await bodyLink(window, "乙").click();
    await expect.poll(() => opened(app)).toEqual(["https://example.com/2"]);

    // 放不下：换行，一列不窄过 180，不横向滚动
    await resizeWindow(app, window, 900, 700);
    await expect.poll(async () => new Set((await boxes()).map((box) => box.top)).size).toBeGreaterThan(1);
    expect(Math.min(...(await boxes()).map((box) => box.width))).toBeGreaterThanOrEqual(180);
    expect(await window.locator(".content-scroll").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-11 列里照常改；改比例马上生效；改坏了、只有一半的照普通文字显示，别的短代码不处理", async () => {
  const { app, window, vault } = await start({ [FAVORITES]: FAVORITES_TEXT });
  try {
    await treeItem(window, "收藏").click();
    const columns = window.locator(".reader .book-columns > li");
    await expect(columns).toHaveCount(3);
    await editBody(window, "cursor", "1:2:");
    await window.keyboard.type("3");
    await window.keyboard.press("Delete");
    await expect.poll(() => readVaultFile(vault, FAVORITES)).toBe(FAVORITES_TEXT.replace("1:2:1", "1:2:3"));
    await expect(columns.nth(2)).toHaveCSS("flex-grow", "3");
    // 列里打字：只多了这几个字
    await editBody(window, "cursor", "工具");
    await window.keyboard.type("箱");
    await expect.poll(() => readVaultFile(vault, FAVORITES)).toBe(FAVORITES_TEXT.replace("1:2:1", "1:2:3").replace("### 工具 ", "### 工具箱 "));

    // 短代码改坏了：照普通文字显示
    await editBody(window, "select", "/columns");
    await window.keyboard.type("/other");
    await expect(columns).toHaveCount(0);
    await expect(window.locator(".reader .book-shortcode")).toHaveCount(0);
    await expect(window.locator(".reader")).toContainText("{{% /other %}}");
  } finally {
    await app.close();
  }
});
