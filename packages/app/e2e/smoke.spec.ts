import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir } from "./launch.ts";
import { articleTitle, openSettings, reloadLibrary, resizeWindow, treeItem } from "./ui.ts";

const cleanup: string[] = [];

test.afterAll(() => {
  cleanup.forEach(removeDir);
});

test("K-2 没有内容仓库时显示首次使用", async () => {
  const dataDir = makeDataDir();
  cleanup.push(dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await expect(window.getByRole("heading", { name: "欢迎使用 SoloBase" })).toBeVisible();
    await window.getByRole("button", { name: "连接资料仓库" }).click();
    const dialog = window.getByRole("dialog", { name: "设置" });
    await expect(dialog.getByRole("button", { name: "克隆到空目录" })).toBeVisible();
    await dialog.getByLabel("Git 远端地址").fill("https://secret@invalid.test/wiki");
    await dialog.getByRole("button", { name: "检查已有目录" }).click();
    await expect(dialog).toContainText("不含密码或令牌");
  } finally {
    await app.close();
  }
});

test("浏览：目录树、正文渲染、大纲、导航、特殊目录、私有标记、过滤", async () => {
  const vault = makeFixtureVault();
  mkdirSync(path.join(vault, "docs", "special"));
  writeFileSync(path.join(vault, "docs", "special", "_index.md"), "---\ntitle: 专题\nspecial: true\n---\n\n专题正文\n");
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  try {
    // R-6 知识库直接打开首篇，关于本站独立，AI 助手从右侧滑出。
    const reader = window.locator(".reader");
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await expect(treeItem(window, "关于")).toHaveCount(0);
    await expect(window.locator(".inspector-dock").getByRole("tab")).toHaveText(["大纲", "属性"]);
    await window.locator(".toolbar").getByRole("button", { name: "AI 助手" }).click();
    await expect(window.locator(".el-drawer:visible")).toContainText("AI 助手");
    await window.keyboard.press("Escape");
    await expect(window.locator(".el-drawer:visible")).toHaveCount(0);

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

    // R-3 大纲：点它记下锚点，这一项高亮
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

    // L-5、R-7 特殊目录：直接打开目录页，没有大纲、进度条和页脚；右边栏是目录属性（U-1）
    await treeItem(window, "专题").click();
    await expect(reader).toContainText("专题正文");
    await expect(window.locator(".inspector-dock").getByRole("tab")).toHaveText(["属性"]);
    await expect(window.locator(".inspector-dock .properties")).toContainText("默认展开");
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

test("U-1 外观是 macOS 的风格：只有浅色，系统是深色也不变；颜色、控件用的是我们的变量，盖过 Element Plus 和 Marko 带来的", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  const style = (selector: string, property: string) =>
    window
      .locator(selector)
      .first()
      .evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
  const WHITE = "rgb(255, 255, 255)";
  const ACCENT = "rgb(0, 122, 255)";
  try {
    // 系统是深色：Playwright 默认替页面定成浅色，这里改成深色
    await window.emulateMedia({ colorScheme: "dark" });
    expect(await window.evaluate(() => matchMedia("(prefers-color-scheme: dark)").matches)).toBe(true);
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    expect(await style("html", "color-scheme")).toBe("light");
    expect(await style("body", "font-size")).toBe("13px");
    expect(await style(".reader #write", "background-color")).toBe(WHITE);
    // 三栏的底色：左边栏浅灰（macOS 上是毛玻璃），正文白，右边栏很浅的灰
    if (process.platform !== "darwin") {
      expect(await style(".sidebar-dock", "background-color")).toBe("rgb(244, 244, 246)");
    }
    expect(await style(".main", "background-color")).toBe(WHITE);
    expect(await style(".inspector-dock", "background-color")).toBe("rgb(250, 250, 251)");
    // 页签是分段控件：浅灰的槽，选中的是白底的一块，没有下划线
    expect(await style(".sidebar-dock .el-tabs__item.is-active", "background-color")).toBe(WHITE);
    expect(await style(".sidebar-dock .el-tabs__active-bar", "display")).toBe("none");
    // 目录树：第一层的目录加粗；当前文章刚点过（焦点在树里）是蓝底白字，焦点离开了是浅灰底
    expect(await style(".sidebar-dock .el-tree-node.is-top > .el-tree-node__content", "font-weight")).toBe("600");
    const active = ".sidebar-dock .el-tree-node.is-active > .el-tree-node__content";
    expect(await style(active, "background-color")).toBe(ACCENT);
    expect(await style(active, "color")).toBe(WHITE);
    await window.locator(".reader .ProseMirror").click();
    expect(await style(active, "background-color")).toBe("rgba(0, 0, 0, 0.11)");
    // 正文的链接色是 Marko 的，不被外壳的样式盖掉（R-1）
    await treeItem(window, "图片与图表").click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    expect(await style(".reader a.md-link", "color")).not.toBe(await style(".reader .ProseMirror p", "color"));
    // 实心蓝的主按钮、对话框 12px 圆角、0.18 的黑的遮罩
    const dialog = await openSettings(window);
    const save = dialog.getByRole("button", { name: "保存" });
    await expect(save).toBeVisible();
    await expect(save).toHaveCSS("background-color", ACCENT);
    await expect(save).toHaveCSS("color", WHITE);
    await expect(save).toHaveCSS("border-top-left-radius", "6px");
    await expect(dialog.locator(".settings")).toBeVisible();
    await expect(window.locator(".el-dialog.settings-dialog")).toHaveCSS("border-top-left-radius", "12px");
    await expect(window.locator(".el-overlay").filter({ has: save })).toHaveCSS("background-color", "rgba(0, 0, 0, 0.18)");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("C-7 CFG-01 设置含个人记忆，放弃后恢复，文库名称不能为空，改了显示在左边栏", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    const dialog = await openSettings(window);
    await expect(dialog.getByRole("menuitem")).toHaveText(["资料仓库", "图床", "AI 助手", "个人记忆", "站点发布"]);
    await dialog.getByRole("button", { name: "检查已有目录" }).click();
    await expect(dialog).toContainText("本地文库可用");
    const name = dialog.getByLabel("文库名称");
    const original = await name.inputValue();
    await name.fill("未保存的名称");
    await expect(dialog).toContainText("有未保存的更改");
    await dialog.getByRole("button", { name: "放弃更改" }).click();
    await expect(dialog).toBeHidden();
    await openSettings(window);
    await expect(name).toHaveValue(original);
    await name.fill("  ");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toContainText("文库名称不能为空");
    await name.fill("我的笔记");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(window.locator(".message-bar")).toContainText("设置已保存");
    await treeItem(window, "私有笔记").click();
    await expect(window.locator(".toolbar .subtitle")).toHaveText("我的笔记");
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

/** 把正文滚到文字是 text 的标题，让它贴着正文区的顶上 */
async function scrollToHeading(window: Page, tag: string, text: string): Promise<void> {
  await window.locator(".content-scroll").evaluate(
    (element, target) => {
      const heading = Array.from(element.querySelectorAll(target.tag)).find((node) => node.textContent?.trim() === target.text);
      element.scrollTop += (heading?.getBoundingClientRect().top ?? 0) - element.getBoundingClientRect().top;
    },
    { tag, text },
  );
}

const LONG_HEADING = "一个特别特别长的小节标题，右边栏里一行放不下，两行也放不下，要在第二行的末尾显示省略号，鼠标停上去才看得到全文";

test("R-3 大纲分层：按前后关系算层，没有的级别不占层；唯一的一级标题是题目；最多三层；每层缩进 12px、有参考线；长标题最多两行", async () => {
  const vault = makeFixtureVault();
  const filler = Array.from({ length: 12 }, () => "填充的正文，把每一节撑得比窗口还高。").join("\n\n");
  const headings = ["### 从三级开头", "## 第一章", "#### 跳过了三级", "##### 第三层", "###### 第四层不列", `## ${LONG_HEADING}`];
  writeFileSync(
    path.join(vault, "docs", "示例 demo", "levels.md"),
    ["---", "title: 标题层级", "weight: 4", "---", "", "# 文章题目", "", ...headings.flatMap((heading) => [heading, "", filler, ""])].join("\n"),
  );
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  try {
    await treeItem(window, "标题层级").click();
    await expect(articleTitle(window)).toHaveText("标题层级");
    const toc = window.locator(".inspector-dock");
    const link = (name: string) => toc.getByRole("link", { name, exact: true });
    // 题目、第四层不列；三级开头的是第 1 层，一级下面跳过的三级不占层
    await expect(toc.locator(".el-anchor__link")).toHaveText(["从三级开头", "第一章", "跳过了三级", "第三层", LONG_HEADING]);
    const left = async (name: string) => Math.round((await link(name).locator(".outline-text").boundingBox())?.x ?? -1);
    const [first, second, third] = [await left("第一章"), await left("跳过了三级"), await left("第三层")];
    expect([await left("从三级开头"), second - first, third - second]).toEqual([first, 12, 12]);
    // 第 1 层字大一号、加粗；第 3 层是次要色
    await expect(link("第一章")).toHaveCSS("font-size", "13px");
    await expect(link("第一章")).toHaveCSS("font-weight", "600");
    await expect(link("跳过了三级")).toHaveCSS("font-size", "12px");
    await expect(link("第三层")).toHaveCSS("color", "rgba(0, 0, 0, 0.56)");
    // 参考线：第几层画几减一条
    const guides = (name: string) => link(name).locator("..").evaluate((item) => getComputedStyle(item).backgroundImage);
    expect(await guides("第一章")).toBe("none");
    expect((await guides("跳过了三级")).match(/linear-gradient/g)).toHaveLength(1);
    expect((await guides("第三层")).match(/linear-gradient/g)).toHaveLength(2);

    // 读到不列的更深标题时，高亮它上面最近的那一项；当前项旁边那条参考线是蓝的
    await scrollToHeading(window, "h6", "第四层不列");
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第三层");
    await expect.poll(() => guides("第三层")).toContain("rgb(0, 122, 255)");
    expect(await guides("跳过了三级")).not.toContain("rgb(0, 122, 255)");

    // 长标题：最多两行，再长省略；鼠标停上去看全文
    const long = link(LONG_HEADING).locator(".outline-text");
    await expect(long).toHaveAttribute("title", LONG_HEADING);
    expect(await long.evaluate((element) => [element.clientHeight, element.scrollHeight > element.clientHeight])).toEqual([36, true]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("R-3 点大纲后正文滚到那个标题，滚动时高亮跟着走；高亮的项在大纲栏里看不见时大纲跟着滚", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    // 窗口矮一点，大纲栏放不下 30 项
    await resizeWindow(app, window, 1300, 600);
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
    // 滚回顶部：第 1 节高亮；它原来滚出了大纲栏，现在大纲跟着滚上去
    const top = toc.getByRole("link", { name: "第 1 节", exact: true });
    await expect(top).not.toBeInViewport();
    await scroller.evaluate((element) => element.scrollTo(0, 0));
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第 1 节");
    await expect(top).toBeInViewport();
    // 往下读到第 26 节：大纲跟着滚下来
    const lower = toc.getByRole("link", { name: "第 26 节", exact: true });
    await expect(lower).not.toBeInViewport();
    await scrollToHeading(window, "h2", "第 26 节");
    await expect(toc.locator(".el-anchor__link.is-active")).toHaveText("第 26 节");
    await expect(lower).toBeInViewport();
  } finally {
    await app.close();
  }
});

test("U-6 焦点在正文里时 Alt+← 照样后退（正文一直可以改，不算输入框）", async () => {
  test.skip(process.platform === "darwin", "macOS 上是 Command+[");
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  cleanup.push(vault, dataDir);
  const { app, window } = await launch(dataDir);
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await treeItem(window, "图片与图表").click();
    await expect(articleTitle(window)).toHaveText("图片与图表");
    await window.locator(".reader .ProseMirror p").first().click();
    await window.keyboard.press("Alt+ArrowLeft");
    await expect(articleTitle(window)).toHaveText("另一篇文章");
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

test("地址里的路径只和真实的文件差大小写：照常显示标题，地址换成真实的写法", async () => {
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
    await reloadLibrary(window);
    await expect(treeItem(window, "新文章")).toBeVisible();
    await expect(window.locator(".message-bar")).toContainText("已重新加载全部文章");
  } finally {
    await app.close();
  }
});

test("D-2 端到端测试能操作页面，上次最大化也不显示窗口或抢焦点", async () => {
  const dataDir = makeDataDir();
  cleanup.push(dataDir);
  writeFileSync(path.join(dataDir, "window-state.json"), JSON.stringify({ isMaximized: true }));
  const { app, window } = await launch(dataDir);
  try {
    await window.getByRole("button", { name: "连接资料仓库" }).click();
    await expect(window.getByRole("dialog", { name: "设置" })).toBeVisible();
    const windows = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map(win => ({ visible: win.isVisible(), focused: win.isFocused() })),
    );
    expect(windows).toEqual([{ visible: false, focused: false }]);
  } finally {
    await app.close();
  }
});
