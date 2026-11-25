import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir } from "./launch.ts";
import { articleTitle, moreMenu, treeItem } from "./ui.ts";

const cleanup: string[] = [];

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

test("K-2 没有内容仓库时显示首次使用", async () => {
  const dataDir = makeDataDir();
  cleanup.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await expect(window.getByRole("heading", { name: "欢迎使用 SoloLog" })).toBeVisible();
    await expect(window.getByRole("button", { name: "选择内容仓库" })).toBeEnabled();
  } finally {
    await app.close();
  }
});

test("浏览：目录树、正文渲染、大纲、导航、特殊目录、私有标记、过滤", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  try {
    // R-6 首页：工具栏标题是「首页」；右边栏只有「AI 助手」一个页签（没有大纲、链接，U-1）
    const reader = window.locator(".reader");
    await expect(reader).toContainText("测试首页的正文");
    await expect(window.locator(".toolbar .title")).toHaveText("首页");
    await expect(window.locator(".doc-footer")).toContainText("_index.md");
    await expect(window.locator(".inspector-dock .inspector-header .el-segmented__item")).toHaveText(["AI 助手"]);

    // L-1、L-3、L-13 目录树：bookFlatSection 默认展开，私有文章带锁
    await expect(treeItem(window, "图片与图表")).toBeVisible();
    await expect(treeItem(window, "私有笔记").locator(".tree-lock")).toBeVisible();

    // R-1、R-2 正文：相对路径图片（目录名有中文和空格）、Mermaid、代码高亮、公式
    await treeItem(window, "图片与图表").click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await expect(window.locator(".toolbar .title")).toHaveText("图片与图表");
    await expect(window.locator(".toolbar .subtitle")).toHaveText("示例目录");
    await expect(window.locator(".sidebar-dock .el-tree-node.is-active")).toContainText("图片与图表");
    const image = reader.locator('img[alt="小圆点"]');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
    await expect(reader.locator("svg").filter({ hasText: "开始" }).first()).toBeVisible({ timeout: 15_000 });
    // 代码高亮：Marko 2.0 的代码块是 CodeMirror，关键字是带样式的 span
    await expect(reader.locator(".md-fences .cm-line span").first()).toBeVisible();

    // R-3 大纲：二级到四级标题；点它记下锚点，这一项高亮
    const toc = window.locator(".inspector-dock");
    await expect(toc.getByRole("link", { name: "第一节 图片" })).toBeVisible();
    await expect(toc.getByRole("link", { name: "2.1 代码" })).toBeVisible();
    await toc.getByRole("link", { name: "第三节 公式与链接" }).click();
    await expect.poll(() => window.evaluate(() => decodeURIComponent(location.hash))).toContain("anchor=第三节");
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第三节 公式与链接");

    // R-1 公式（MathJax 输出 SVG）
    await expect(reader.locator("mjx-container svg").first()).toBeVisible({ timeout: 15_000 });

    // R-9 打开另一篇，再后退、前进（快捷键和工具栏按钮）
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect(reader).toContainText("这是另一篇。");
    await window.keyboard.press(process.platform === "darwin" ? "Meta+BracketLeft" : "Alt+ArrowLeft");
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await window.getByRole("button", { name: "前进" }).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");

    // R-4 阅读进度：长文章有进度条，滚到底是 100。正文是边滚边渲染的，滚到底之后它还会变高，所以一直往底滚到不动为止
    await treeItem(window, "长文章").click();
    await expect(articleTitle(window)).toHaveText("长文章");
    const progress = window.locator(".reading-progress[role=progressbar]");
    await expect(progress).toHaveAttribute("aria-valuenow", "0");
    const scroller = window.locator(".content-scroll");
    await expect
      .poll(async () => {
        await scroller.evaluate((element) => element.scrollTo(0, element.scrollHeight));
        return progress.getAttribute("aria-valuenow");
      })
      .toBe("100");

    // L-5、R-7 特殊目录：直接打开目录页，没有大纲、进度条和页脚；右边栏只有「AI 助手」（U-1）
    await treeItem(window, "关于").click();
    await expect(reader).toContainText("联系方式");
    await expect(window.locator(".inspector-dock .inspector-header .el-segmented__item")).toHaveText(["AI 助手"]);
    await expect(window.locator(".doc-footer")).toHaveCount(0);
    await expect(window.locator(".reading-progress")).toHaveCount(0);

    // U-1 左边栏可以收起、展开
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).click();
    await expect(window.locator(".sidebar-dock")).toHaveCount(0);
    await window.getByRole("button", { name: "显示 / 隐藏左边栏" }).click();
    await expect(window.locator(".sidebar-dock")).toHaveCount(1);

    // L-4 按标题过滤
    const filter = window.getByPlaceholder("按标题过滤");
    await filter.fill("另一");
    await expect(treeItem(window, "另一篇文章")).toBeVisible();
    await expect(treeItem(window, "图片与图表")).toBeHidden();
    await filter.fill("没有这个词");
    await expect(window.locator(".sidebar-dock")).toContainText("没有匹配的文章");
    await filter.fill("");
    await expect(treeItem(window, "图片与图表")).toBeVisible();

    // 界面里没有报错（含 CSP 拦截）
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("C-7 设置：知识库名称不能为空，改了显示在左边栏", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await moreMenu(window, "设置…");
    const dialog = window.getByRole("dialog", { name: "设置" });
    await expect(dialog).toBeVisible();
    const name = dialog.getByLabel("知识库名称（左边栏顶部显示）");
    await name.fill("  ");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toContainText("知识库名称不能为空");
    await name.fill("我的笔记");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(window.locator(".vault-name")).toHaveText("我的笔记");
    await expect(window.locator(".message-bar")).toContainText("设置已保存");
  } finally {
    await app.close();
  }
});

test("R-5 正文里的链接：按住 Ctrl（macOS ⌘）点击打开；本文锚点平滑滚过去并记下，别的文章带锚点打开到那个标题", async () => {
  const vault = makeFixtureVault();
  // 本文锚点：开头的链接指向末尾的标题，中间撑开足够的高度
  const filler = Array.from({ length: 60 }, (_, index) => `第 ${index + 1} 段占位的文字。`).join("\n\n");
  writeFileSync(
    path.join(vault, "docs", "示例 demo", "anchors.md"),
    `---\ntitle: 锚点\nweight: 9\n---\n\n[跳到末节](#末节) · [没有的标题](#没有这个标题)\n\n${filler}\n\n## 末节\n\n最后一段。\n`,
  );
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  const anchor = () => window.evaluate(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("anchor"));
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  try {
    await treeItem(window, "图片与图表").click();
    const link = window.locator(".reader a.md-link", { hasText: /^另一篇$/ });
    // 不按 Ctrl：不打开，也不改掉地址
    const before = await window.evaluate(() => location.hash);
    await link.click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    expect(await window.evaluate(() => location.hash)).toBe(before);
    await link.click({ modifiers: [modifier] });
    await expect(articleTitle(window)).toHaveText("另一篇文章");

    // 别的文章的小节（other.md#另一篇的小节）：打开那篇，地址里带着锚点（R-9 载入后定位到那个标题）
    await window.goBack();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await window.locator(".reader a.md-link", { hasText: /^另一篇的小节$/ }).click({ modifiers: [modifier] });
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await expect.poll(anchor).toBe("另一篇的小节");

    // 本文锚点：滚到末节，地址里记下
    await treeItem(window, "锚点").click();
    await expect(articleTitle(window)).toHaveText("锚点");
    const scroller = window.locator(".content-scroll");
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(0);
    await window.locator(".reader a.md-link", { hasText: /^跳到末节$/ }).click({ modifiers: [modifier] });
    await expect.poll(anchor).toBe("末节");
    await expect(window.locator(".reader h2", { hasText: "末节" })).toBeInViewport();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);

    // 文中没有的标题：提示，地址里不记
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await window.locator(".reader a.md-link", { hasText: /^没有的标题$/ }).click({ modifiers: [modifier] });
    await expect(window.locator(".message-bar")).toContainText("文中没有这个标题");
    expect(await anchor()).toBe("末节");

    // 编辑模式下照样 Ctrl+单击就滚过去（Marko 自己会把光标移过去，这里先拦下）
    await window.locator(".mode-switch").getByText("编辑", { exact: true }).click();
    await expect(scroller).toHaveJSProperty("scrollTop", 0);
    await window.locator(".reader a.md-link", { hasText: /^跳到末节$/ }).click({ modifiers: [modifier] });
    await expect(window.locator(".reader h2", { hasText: "末节" })).toBeInViewport();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
  } finally {
    await app.close();
  }
});

test("R-2 相对路径的图片：Markdown 写的、HTML 写的（<img src>）、上一级目录里的都显示（Marko 2.0 经 host.resolveUrl 解析）", async () => {
  const vault = makeFixtureVault();
  mkdirSync(path.join(vault, "docs", "示例 demo", "子目录"));
  writeFileSync(
    path.join(vault, "docs", "示例 demo", "子目录", "images.md"),
    "---\ntitle: 相对图片\nweight: 9\n---\n\n![上一级](../assets/dot.png)\n\n<img src=\"../assets/dot.png\" alt=\"HTML 写的\">\n",
  );
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await window.evaluate(() => {
      location.hash = "#/?doc=" + encodeURIComponent("示例 demo/子目录/images.md");
    });
    await expect(articleTitle(window)).toHaveText("相对图片");
    for (const alt of ["上一级", "HTML 写的"]) {
      const image = window.locator(`.reader img[alt="${alt}"]`);
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
      expect(await image.evaluate((element: HTMLImageElement) => new URL(element.src).pathname)).toBe(
        `/vault/docs/${encodeURIComponent("示例 demo")}/assets/dot.png`,
      );
    }
  } finally {
    await app.close();
  }
});

test("R-3 点大纲后正文滚到那个标题，滚动时高亮跟着走", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await treeItem(window, "长文章").click();
    const toc = window.locator(".inspector-dock");
    const scroller = window.locator(".content-scroll");
    await toc.getByRole("link", { name: "第 25 节" }).click();
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第 25 节");
    // 点大纲是平滑滚动：等它停稳（位置不再变）再滚回顶部，不然动画的后几帧又把它滚回去
    let last = -1;
    await expect
      .poll(async () => {
        const top = await scroller.evaluate((element) => element.scrollTop);
        const settled = top === last;
        last = top;
        return settled;
      })
      .toBe(true);
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第 1 节");
  } finally {
    await app.close();
  }
});

test("R-9 重启后打开上次最后看的文章", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);

  const first = await launch(dataDir);
  await treeItem(first.window, "另一篇文章").click();
  await expect(articleTitle(first.window)).toHaveText("另一篇文章");
  await first.app.close();

  const second = await launch(dataDir);
  try {
    await expect(articleTitle(second.window)).toHaveText("另一篇文章");
    await expect(second.window.locator(".sidebar-dock .el-tree-node.is-active")).toContainText("另一篇文章");
  } finally {
    await second.app.close();
  }
});

test("地址里的路径只和真实的文件差大小写：照常显示标题，地址换成真实的写法（M5 复核）", async () => {
  test.skip(process.platform === "linux", "Linux 的文件系统分大小写，打开的不是同一个文件");
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  try {
    // 等应用起来（启动时会自己导航一次）再改地址
    await expect(treeItem(window, "另一篇文章")).toBeVisible();
    await window.evaluate(() => {
      location.hash = `#/?doc=${encodeURIComponent("示例 DEMO/OTHER.md")}`;
    });
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    // 查询参数里的空格编码成 +
    await expect.poll(() => window.evaluate(() => decodeURIComponent(location.hash).replace(/\+/g, " "))).toContain("doc=示例 demo/other.md");
    await expect(window.locator(".toolbar")).toContainText("另一篇文章");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("K-5 重新加载读到外面新增的文章", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await expect(treeItem(window, "图片与图表")).toBeVisible();
    writeFileSync(path.join(vault, "docs", "示例 demo", "new.md"), "---\ntitle: 新文章\n---\n正文\n");
    await window.getByRole("button", { name: "重新加载" }).click();
    await expect(treeItem(window, "新文章")).toBeVisible();
    await expect(window.locator(".message-bar")).toContainText("已重新加载全部文章");
  } finally {
    await app.close();
  }
});
