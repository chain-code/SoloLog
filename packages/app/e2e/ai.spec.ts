import { expect, type Page, test } from "@playwright/test";
import { claudeEvents, claudeJson, fakeVector } from "../../core/test/fixtures/fake-ai.ts";
import { type FakeAiReply, type FakeAiRequest, type FakeAiServer, startFakeAi } from "./fakeAi.ts";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, editBody, editStatus, enterEditMode, moreMenu, selectBetween, treeItem } from "./ui.ts";

/**
 * M6 应用内的 AI（A-1～A-11、S-7）：AI 用测试里起的本地假服务（docs/architecture.md 12.1 节）——
 * 应用按环境变量 SOLOLOG_ANTHROPIC_BASE_URL（只有没打包时认）连它，向量服务的地址在设置里填它。不调真接口。
 */
const dirs: string[] = [];
let server: FakeAiServer;
/** 每个测试按需要换 */
let reply: (request: FakeAiRequest) => FakeAiReply;

test.beforeAll(async () => {
  server = await startFakeAi((request) => reply(request));
});

test.afterAll(async () => {
  await server.close();
  dirs.splice(0).forEach(removeDir);
});

/** 默认的回答：引用请求里第一个 document 的开头一段；Models 接口说模型在；向量按文字算 */
function defaultReply(request: FakeAiRequest): FakeAiReply {
  if (request.path.startsWith("/v1/models/")) {
    return { json: { id: "claude-opus-5-5", type: "model", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z" } };
  }
  if (request.path === "/v1/embeddings") {
    const input = (request.body as { input: string[] }).input;
    return { json: { object: "list", data: input.map((text, index) => ({ object: "embedding", embedding: fakeVector(text, 16), index })), model: "voyage-4-large", usage: { total_tokens: 10 } } };
  }
  const body = request.body as { messages: Array<{ content: Array<{ type: string; source?: { data?: string } }> | string }> };
  const last = body.messages.at(-1)?.content;
  const first = Array.isArray(last) ? last.find((block) => block.type === "document")?.source?.data ?? "" : "";
  const quote = first.slice(0, 6);
  return {
    events: claudeEvents({
      thinking: true,
      texts: quote ? ["根据知识库，", { text: "这是相关的内容。", citations: [{ document_index: 0, cited_text: quote }] }] : ["知识库里没有相关内容。"],
      pieces: 3,
    }),
  };
}

async function start(extra: Record<string, string> = {}) {
  reply = defaultReply;
  const vault = makeFixtureVault();
  for (const [relative, content] of Object.entries(extra)) {
    writeVaultFile(vault, relative, content);
  }
  const dataDir = makeDataDir(vault, { ai: { model: "claude-opus-5-5", embedModel: "voyage-4-large", embedBaseUrl: `${server.url}/v1`, excludePrivate: false } });
  dirs.push(vault, dataDir);
  const launched = await launch(dataDir, { SOLOLOG_ANTHROPIC_BASE_URL: server.url });
  return { ...launched, vault };
}

/** 设置的「AI」页里填一个密钥（A-1） */
async function fillKey(window: Page, label: string, value: string): Promise<void> {
  await moreMenu(window, "设置…");
  const dialog = window.getByRole("dialog", { name: "设置" });
  await dialog.getByRole("menuitem", { name: "AI" }).click();
  await dialog.getByLabel(label).fill(value);
  const row = dialog.locator(".secret-row", { has: window.getByLabel(label) });
  await row.getByRole("button", { name: "保存" }).click();
  await expect(row.locator(".secret-state")).toHaveText("已填");
}

async function closeSettings(window: Page): Promise<void> {
  await window.getByRole("dialog", { name: "设置" }).getByRole("button", { name: "取消" }).click();
}

/** 打开右边栏的「AI 助手」页签 */
async function openAssistant(window: Page) {
  await window.locator(".inspector .el-segmented").getByText("AI 助手", { exact: true }).click();
  return window.locator(".assistant");
}

/** 选中文字后浮出的 AI 写作菜单（A-4） */
function bubble(window: Page) {
  return window.getByRole("toolbar", { name: "AI 写作" });
}

function bubbleItem(window: Page, name: string) {
  return bubble(window).getByRole("button", { name, exact: true });
}

/** 正文的编辑器上装着几个浮出菜单的插件（编辑器实例是 Tiptap 挂在 .ProseMirror 元素上的） */
function bubblePlugins(window: Page): Promise<number> {
  return window.evaluate(() => {
    const dom = document.querySelector(".reader .ProseMirror") as (HTMLElement & { editor?: { state: { plugins: Array<{ key: string }> } } }) | null;
    return dom?.editor?.state.plugins.filter((plugin) => plugin.key.startsWith("sololog-assist-bubble$")).length ?? -1;
  });
}

/** 「更多」菜单的「AI 写作…」：打开命令面板，只列出写作的几个动作；返回按名字找一项的函数（A-4） */
async function openWritingPalette(window: Page) {
  await moreMenu(window, "AI 写作…");
  return (name: string) => window.locator(".el-autocomplete-suggestion li:visible", { hasText: `AI 写作：${name}` });
}

test("A-1 填密钥、测试：页面上只显示「已填」；没填时 AI 助手提示去设置", async () => {
  const { app, window, errors } = await start();
  try {
    const panel = await openAssistant(window);
    await expect(panel).toContainText("还没有填 Anthropic 的 API 密钥");
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    const dialog = window.getByRole("dialog", { name: "设置" });
    const row = dialog.locator(".secret-row").first();
    await row.getByRole("button", { name: "测试" }).click();
    await expect(dialog.locator(".result.ok").first()).toContainText("密钥可以用，模型 claude-opus-5-5 可以调用");
    // 页面上、输入框里都不回显密钥
    await expect(dialog).not.toContainText("sk-ant-test");
    await closeSettings(window);
    await expect(panel).not.toContainText("还没有填 Anthropic 的 API 密钥");
    expect(server.requests.some((request) => request.path === "/v1/models/claude-opus-5-5")).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 A-3 A-6 A-10 问答：流式显示，回答带引用和出处，点出处打开文章；存为文章（私有，进收集箱）", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    const panel = await openAssistant(window);
    await panel.getByLabel("问题").fill("另一篇文章讲了什么？");
    await panel.getByLabel("问题").press("Enter");
    const turn = panel.locator(".turn").last();
    await expect(turn.locator(".markdown")).toContainText("根据知识库，这是相关的内容。");
    await expect(turn.locator("sup.cite")).toHaveText("1");
    const source = turn.locator(".sources li").first();
    await expect(source).toBeVisible();
    await expect(turn.locator(".usage")).toContainText("输入");
    // 请求里：document 块开了引用，问题在最后
    const request = server.requests.find((item) => item.path === "/v1/messages");
    const content = (request?.body as { messages: Array<{ content: Array<{ type: string; citations?: { enabled: boolean }; text?: string }> }> }).messages[0]?.content ?? [];
    expect(content[0]).toMatchObject({ type: "document", citations: { enabled: true } });
    expect(content.at(-1)).toMatchObject({ type: "text", text: "另一篇文章讲了什么？" });
    // 点出处：中间打开那篇
    const sourceTitle = (await source.locator(".source-title").textContent())?.split(" › ")[0]?.trim() ?? "";
    await source.locator(".source-link").click();
    await expect(articleTitle(window)).toHaveText(sourceTitle);
    // 存为文章
    await turn.getByRole("button", { name: "存为文章" }).click();
    const saveDialog = window.getByRole("dialog", { name: "把这一条回答存为文章" });
    await saveDialog.getByRole("button", { name: "存为文章" }).click();
    await expect(window.locator(".message-bar")).toContainText("已存为文章（私有）");
    // 全角的问号在文件名里可以用，原样留着
    const saved = readVaultFile(vault, "docs/收集箱/另一篇文章讲了什么？.md");
    expect(saved).toContain("draft: true");
    expect(saved).toContain("## 另一篇文章讲了什么？");
    expect(saved).toContain("[1]");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 停止：已经生成的部分保留，标明已停止；出错时显示原因、可以重试", async () => {
  const { app, window, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    reply = () => ({ events: claudeEvents({ texts: ["第一句。", "第二句。", "第三句。", "第四句。"], pieces: 1 }), delayMs: 300 });
    const panel = await openAssistant(window);
    await panel.getByLabel("问题").fill("慢慢说");
    await panel.getByLabel("问题").press("Enter");
    await expect(panel.locator(".streaming")).toContainText("第一句。");
    await panel.getByRole("button", { name: "停止" }).click();
    await expect(panel.locator(".stopped")).toContainText("已停止");
    reply = () => ({ json: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, status: 401 });
    await panel.getByLabel("问题").fill("再问");
    await panel.getByLabel("问题").press("Enter");
    await expect(panel.locator(".failed")).toContainText("密钥不对或已经失效");
    reply = () => ({ events: claudeEvents({ texts: ["重试成功。"], pieces: 1 }) });
    await panel.getByRole("button", { name: "重试" }).click();
    await expect(panel.locator(".turn").last().locator(".markdown")).toContainText("重试成功。");
    // 重试的是同一个问题
    const retried = server.requests.findLast((item) => item.path === "/v1/messages");
    expect(JSON.stringify((retried?.body as { messages: unknown[] }).messages.at(-1))).toContain("再问");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 A-7 写作辅助：选中一段，旁边浮出菜单；润色的结果按差异显示，「应用」后进入正文（未保存）", async () => {
  const { app, window, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    reply = () => ({ events: claudeJson({ text: "这是润色后的一句。" }) });
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    // 选中「这是另一篇。」：菜单浮在选区旁边（上方，放不下时在下方），横向和选区对得上
    await editBody(window, "select", "这是另一篇。");
    await expect(bubble(window)).toBeVisible();
    const box = await bubble(window).boundingBox();
    const range = await window.evaluate(() => {
      const rect = document.getSelection()?.getRangeAt(0).getBoundingClientRect();
      return rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null;
    });
    if (!box || !range) {
      throw new Error("没量到菜单或选区的位置");
    }
    const gap = box.y + box.height <= range.top ? range.top - (box.y + box.height) : box.y - range.bottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(20);
    expect(box.x < range.right && box.x + box.width > range.left).toBe(true);
    // 点到正文外面收起：先按一下菜单里不是按钮的地方（图标），再点页脚
    await bubble(window).locator(".bubble-icon").click();
    await window.locator(".doc-footer").click();
    await expect(bubble(window)).toBeHidden();
    // 按 Esc 收起
    await editBody(window, "select", "这是另一篇。");
    await expect(bubble(window)).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(bubble(window)).toBeHidden();
    // 切到阅读模式时拿掉（插件也注销），回到编辑模式再装上一个
    await window.locator(".mode-switch").getByText("阅读", { exact: true }).click();
    await expect.poll(() => bubblePlugins(window)).toBe(0);
    await enterEditMode(window);
    await expect.poll(() => bubblePlugins(window)).toBe(1);
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "润色").click();
    const dialog = window.getByRole("dialog", { name: "AI · 润色" });
    // 点了以后菜单收起，不留在差异窗口底下
    await expect(bubble(window)).toBeHidden();
    await expect(dialog.locator("td.d2h-ins:not(.d2h-code-linenumber)")).toContainText("这是润色后的一句。");
    await dialog.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".reader")).toContainText("这是润色后的一句。");
    await expect(editStatus(window)).toHaveText("未保存");
    const request = server.requests.findLast((item) => item.path === "/v1/messages");
    expect((request?.body as { messages: Array<{ content: string }> }).messages[0]?.content).toContain("<选中的文字>\n这是另一篇。\n</选中的文字>");
    // 放弃修改再关：不然关窗口时会问要不要保存（E-4）
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).not.toHaveText("未保存");

    // 「续写」：结果插在光标处；选中了文字时也不换掉它（光标取选区的末尾）
    reply = () => ({ events: claudeJson({ text: "接着写的一句。" }) });
    const editAt = (action: "cursor" | "select" | "prepend") => editBody(window, action, action === "prepend" ? "开头加的字。" : "这是另一篇。");
    await editAt("select");
    await bubbleItem(window, "续写").click();
    const kept = window.getByRole("dialog", { name: "AI · 续写" });
    await expect(kept.locator("td.d2h-ins:not(.d2h-code-linenumber)")).toContainText("接着写的一句。");
    await kept.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".reader")).toContainText("这是另一篇。接着写的一句。");
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).not.toHaveText("未保存");

    // 没选中文字时不浮出菜单，「续写」从命令面板用（「更多」里的「AI 写作…」）；
    // 等结果期间前面的正文改了（位置挪了），「应用」不插，说明原因
    await editAt("cursor");
    await window.waitForTimeout(400);
    await expect(bubble(window)).toBeHidden();
    const palette = await openWritingPalette(window);
    await palette("续写").click();
    const insertDialog = window.getByRole("dialog", { name: "AI · 续写" });
    await expect(insertDialog.locator("td.d2h-ins:not(.d2h-code-linenumber)")).toContainText("接着写的一句。");
    await editAt("prepend");
    await insertDialog.getByRole("button", { name: "应用" }).click();
    await expect(insertDialog).toContainText("正文在这期间改过了");
    await insertDialog.getByRole("button", { name: "放弃" }).click();
    await expect(window.locator(".reader")).not.toContainText("接着写的一句。");
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).not.toHaveText("未保存");

    // 换了文章（Marko 重建编辑器）以后照常浮出，编辑器上还是一个菜单插件
    await treeItem(window, "长文章").click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await editBody(window, "select", "这一段是填充的正文");
    await expect(bubble(window)).toBeVisible();
    await expect.poll(() => bubblePlugins(window)).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 选区跨了标题、列表时要换掉选区的几项灰着（写明原因），全选时不浮出菜单（命令面板里写明原因）；连着的几段正文能改；列表项里的结果合成一行，列表不被拆开", async () => {
  const { app, window, errors } = await start({
    "docs/示例 demo/blocks.md": ["---", "title: 几种块", "weight: 7", "---", "", "第一段正文。", "", "第二段正文。", "", "## 小节标题", "", "- 列表第一项", "- 列表第二项", ""].join("\n"),
  });
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    await treeItem(window, "几种块").click();
    await enterEditMode(window);
    const polish = bubbleItem(window, "润色");

    // 从正文选到标题：按文字取会丢掉标题的 ##，写回就变成段落——灰着，写明原因；插在选区末尾的续写能用
    await selectBetween(window, "第二段", "小节标题");
    await expect(polish).toBeDisabled();
    await expect(polish).toHaveAttribute("title", /跨了标题、列表/);
    await expect(bubbleItem(window, "续写")).toBeEnabled();
    // 点灰着的项什么都不做；之后点到正文外面照样收起
    await polish.click({ force: true });
    await expect(bubble(window)).toBeVisible();
    await window.locator(".doc-footer").click();
    await expect(bubble(window)).toBeHidden();
    // 全选（Marko 的 Ctrl+A）：不是文字选区，一项都用不了，菜单收起；命令面板里灰着，写明原因
    await selectBetween(window, "第二段", "小节标题");
    await expect(bubble(window)).toBeVisible();
    await window.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await expect(bubble(window)).toBeHidden();
    await window.waitForTimeout(400);
    await expect(bubble(window)).toBeHidden();
    const palette = await openWritingPalette(window);
    await expect(palette("润色")).toContainText("先在正文里点一下");
    await expect(palette("续写")).toContainText("先在正文里点一下");
    await window.keyboard.press("Escape");
    await expect(window.getByLabel("命令面板")).toBeHidden();

    // 连着的两段正文：可以，结果的两段照样是两段
    reply = () => ({ events: claudeJson({ text: "改过的第一段。\n\n改过的第二段。" }) });
    await selectBetween(window, "第一段正文。", "第二段正文。");
    await polish.click();
    const both = window.getByRole("dialog", { name: "AI · 润色" });
    await expect(both.locator("td.d2h-ins:not(.d2h-code-linenumber)").first()).toContainText("改过的");
    await both.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".reader .ProseMirror > p", { hasText: "改过的第一段。" })).toHaveCount(1);
    await expect(window.locator(".reader .ProseMirror > p", { hasText: "改过的第二段。" })).toHaveCount(1);
    await expect(window.locator(".reader h2", { hasText: "小节标题" })).toBeVisible();

    // 列表项里：扩写成两段的结果合成一行（差异里看到的就是写进去的），列表还是两项
    reply = () => ({ events: claudeJson({ text: "列表第一项，\n\n扩写的一句。" }) });
    await editBody(window, "select", "列表第一项");
    await bubbleItem(window, "扩写").click();
    const expand = window.getByRole("dialog", { name: "AI · 扩写" });
    await expect(expand.locator("td.d2h-ins:not(.d2h-code-linenumber)")).toContainText("列表第一项， 扩写的一句。");
    await expand.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".reader li")).toHaveCount(2);
    await expect(window.locator(".reader li").first()).toContainText("列表第一项， 扩写的一句。");
    await window.getByRole("button", { name: "重置修改" }).click();
    await expect(editStatus(window)).not.toHaveText("未保存");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-5 整理建议：逐项勾选，应用后标题、标签写入", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    reply = () => ({ events: claudeJson({ title: "整理后的标题", tags: ["整理"], description: "一句摘要。", section: "示例 demo" }) });
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await window.locator(".inspector .el-segmented").getByText("属性", { exact: true }).click();
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const dialog = window.getByRole("dialog", { name: "AI 整理建议" });
    await expect(dialog).toContainText("整理后的标题");
    await dialog.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".message-bar")).toContainText("已应用整理建议");
    const raw = readVaultFile(vault, "docs/示例 demo/other.md");
    expect(raw).toContain("整理后的标题");
    expect(raw).toContain("整理");
    expect(raw).toContain("一句摘要。");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-8 S-7 生成向量（任务面板显示进度），之后搜索打开「语义」开关，结果标出命中方式", async () => {
  const { app, window, errors } = await start();
  try {
    await fillKey(window, "向量服务（Voyage）的密钥", "pa-test");
    const dialog = window.getByRole("dialog", { name: "设置" });
    await dialog.getByRole("button", { name: "生成向量…" }).click();
    const panel = window.getByRole("dialog", { name: "生成向量" });
    await panel.getByRole("button", { name: "开始生成向量" }).click();
    await expect(panel.locator(".el-alert")).toContainText("向量已生成");
    expect(server.requests.some((request) => request.path === "/v1/embeddings")).toBe(true);
    await panel.locator(".el-dialog__headerbtn").click();
    // 任务面板是从设置窗口打开的：关掉它才回到主界面
    await closeSettings(window);
    await window.locator(".sidebar-dock .el-segmented").getByText("搜索", { exact: true }).click();
    // Element Plus 的开关把 input 藏起来了：点它外面那层
    const semantic = window.getByRole("switch", { name: "语义" });
    await expect(semantic).toBeEnabled();
    await window.locator(".search-panel .el-switch").click();
    await expect(semantic).toBeChecked();
    await window.getByRole("textbox", { name: "全文搜索" }).fill("另一篇");
    await expect(window.locator(".search-panel .match-tag").first()).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("X-6 回答里的外链图片不显示、不去请求（不然模型给的地址能把问题和片段带出去）", async () => {
  const { app, window, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    const leak = `${server.url}/leak?q=secret`;
    reply = (request) => {
      if (request.path === "/leak") {
        return { json: {} };
      }
      if (request.path === "/v1/messages") {
        return { events: claudeEvents({ texts: [`看这张图：![示意](${leak})，再看[链接](${leak})。`], pieces: 3 }), delayMs: 30 };
      }
      return defaultReply(request);
    };
    const panel = await openAssistant(window);
    await panel.getByLabel("问题").fill("给我看张图");
    await panel.getByLabel("问题").press("Enter");
    const answer = panel.locator(".turn").last().locator(".markdown");
    await expect(answer).toContainText("再看");
    await expect(answer.locator("img")).toHaveCount(0);
    await expect(answer.getByRole("link", { name: "示意" })).toHaveAttribute("href", leak);
    expect(server.requests.some((request) => request.path === "/leak")).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-5 整理建议：前一篇的结果晚到，不会盖到后一篇的窗口里（「应用」写进的是后一篇）", async () => {
  const { app, window, vault, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    await closeSettings(window);
    reply = (request) => {
      if (request.path !== "/v1/messages") {
        return defaultReply(request);
      }
      return JSON.stringify(request.body).includes("另一篇文章")
        ? { events: claudeJson({ title: "来自A的建议标题", tags: ["A标签"], description: "A 的摘要。", section: "" }), delayMs: 300 }
        : { events: claudeJson({ title: "B 的建议标题", tags: ["B标签"], description: "B 的摘要。", section: "" }) };
    };
    await treeItem(window, "另一篇文章").click();
    await enterEditMode(window);
    await window.locator(".inspector .el-segmented").getByText("属性", { exact: true }).click();
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const first = window.getByRole("dialog", { name: "AI 整理建议 · 另一篇文章" });
    await expect(first).toContainText("生成建议中");
    await first.locator(".el-dialog__headerbtn").click();
    await treeItem(window, "长文章").click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const second = window.getByRole("dialog", { name: "AI 整理建议 · 长文章" });
    await expect(second).toContainText("B 的建议标题");
    // 等前一篇的结果到（每个事件停 0.3 秒）
    await window.waitForTimeout(4000);
    await expect(second).toContainText("B 的建议标题");
    await expect(second).not.toContainText("来自A的建议标题");
    await second.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".message-bar")).toContainText("已应用整理建议");
    expect(readVaultFile(vault, "docs/示例 demo/long.md")).toContain("B 的建议标题");
    expect(readVaultFile(vault, "docs/示例 demo/other.md")).not.toContain("来自A的建议标题");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-9 打开「AI 不读取私有文章」后，私有文章上选中文字不浮出写作菜单（命令面板里灰着），整理建议、「当前文章」范围灰掉，都写明原因", async () => {
  const { app, window, errors } = await start();
  try {
    await fillKey(window, "Anthropic 的 API 密钥", "sk-ant-test");
    const settings = window.getByRole("dialog", { name: "设置" });
    await settings.getByText("AI 不读取私有文章").click();
    await settings.locator(".actions").getByRole("button", { name: "保存" }).click();
    await expect(settings).toBeHidden();
    await treeItem(window, "私有笔记").click();
    await enterEditMode(window);
    const reason = "设置里打开了「AI 不读取私有文章」，这篇是私有的";
    // 一项都用不了：选中文字也不浮出菜单
    await editBody(window, "select", "只给自己看。");
    await window.waitForTimeout(600);
    await expect(bubble(window)).toBeHidden();
    const palette = await openWritingPalette(window);
    await expect(palette("续写")).toContainText(reason);
    await expect(palette("润色")).toContainText(reason);
    await window.keyboard.press("Escape");
    await expect(window.getByLabel("命令面板")).toBeHidden();
    await window.locator(".inspector .el-segmented").getByText("属性", { exact: true }).click();
    const suggest = window.getByRole("button", { name: "AI 建议…" });
    await expect(suggest).toBeDisabled();
    await expect(suggest).toHaveAttribute("title", reason);
    const panel = await openAssistant(window);
    await expect(panel.locator(".scope-note")).toContainText(reason);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("U-6 Ctrl+Shift+A（macOS ⌘⇧A）打开 AI 助手", async () => {
  const { app, window, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    const selected = window.locator(".inspector .inspector-header .el-segmented__item.is-selected");
    await expect(selected).toHaveText("大纲");
    await window.keyboard.press(process.platform === "darwin" ? "Meta+Shift+KeyA" : "Control+Shift+KeyA");
    await expect(selected).toHaveText("AI 助手");
    await expect(window.locator(".assistant")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
