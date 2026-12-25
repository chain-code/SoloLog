import { readFileSync } from "node:fs";
import path from "node:path";
import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import type { Settings } from "@sololog/core/contract";
import { type FakeAiTool, makeFakeAiTool } from "./fakeAi.ts";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { articleTitle, editBody, openSettings, saveStatus, selectBetween, treeItem } from "./ui.ts";

/**
 * 应用内的 AI（A-1～A-11）：AI 工具是假的（docs/architecture.md 12.1 节）——应用按环境变量 SOLOLOG_AI_TOOL_PATH
 * （只有没打包时认）把 claude、codex、dsh 都指到 core 的 fake-ai-cli.mjs。不调真工具。
 */
const dirs: string[] = [];

test.afterAll(() => {
  dirs.splice(0).forEach(removeDir);
});

/** 启动应用：tool 是设置里选的工具；fake 为假时不给假工具（三个工具都找不到） */
async function start(options: { extra?: Record<string, string>; preferences?: Settings["ai"]; fake?: boolean } = {}) {
  const vault = makeFixtureVault();
  for (const [relative, content] of Object.entries(options.extra ?? {})) {
    writeVaultFile(vault, relative, content);
  }
  const dataDir = makeDataDir(vault, { ai: options.preferences ?? { tool: "claude" } });
  const ai: FakeAiTool = makeFakeAiTool();
  dirs.push(vault, dataDir, ai.dir);
  const launched = await launch(dataDir, options.fake === false ? {} : ai.env);
  return { ...launched, vault, dataDir, ai };
}

/** 打开右侧的「AI 助手」抽屉 */
async function openAssistant(window: Page) {
  if (!await window.locator(".assistant").isVisible()) await window.locator(".toolbar").getByRole("button", { name: "AI 助手" }).click();
  return window.locator(".assistant");
}

async function ask(window: Page, question: string) {
  const panel = await openAssistant(window);
  await panel.getByLabel("问题", { exact: true }).fill(question);
  await panel.getByLabel("问题", { exact: true }).press("Enter");
  return panel;
}

/** 选中文字后浮出的划词菜单（A-4） */
function bubble(window: Page) {
  return window.getByRole("toolbar", { name: "划词菜单" });
}

function bubbleItem(window: Page, name: string) {
  return bubble(window).getByRole("button", { name, exact: true });
}

/** 剪贴板里的文字（Windows 上读回来是 \r\n，换成 \n） */
async function clipboardText(app: ElectronApplication): Promise<string> {
  return (await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, "\n");
}

/** 正文的编辑器上装着几个浮出菜单的插件（编辑器实例是 Tiptap 挂在 .ProseMirror 元素上的） */
function bubblePlugins(window: Page): Promise<number> {
  return window.evaluate(() => {
    const dom = document.querySelector(".reader .ProseMirror") as (HTMLElement & { editor?: { state: { plugins: Array<{ key: string }> } } }) | null;
    return dom?.editor?.state.plugins.filter((plugin) => plugin.key.startsWith("sololog-selection-bubble$")).length ?? -1;
  });
}

test("A-1 设置的「AI 助手」页：三个工具的卡片（找到的显示版本），「测试」显示能用；选的工具跟着「保存」走，AI 助手写着用的是哪个", async () => {
  const { app, window, dataDir, ai, errors } = await start();
  try {
    const panel = await openAssistant(window);
    await expect(panel.locator(".tool-name")).toHaveText("用 Claude Code 回答");
    const dialog = await openSettings(window);
    await dialog.getByRole("menuitem", { name: "AI 助手" }).click();
    const cards = dialog.locator(".tool-card");
    await expect(cards).toHaveCount(3);
    await expect(cards.nth(0)).toContainText("Claude Code");
    await expect(cards.nth(0)).toContainText("Anthropic");
    await expect(cards.nth(1)).toContainText("OpenAI");
    await expect(cards.nth(2)).toContainText("DeepSeek Harness");
    for (const [index, version] of [
      [0, "1.0.0"],
      [1, "1.0.0"],
      [2, "0.2.2-rc.5"],
    ] as const) {
      await expect(cards.nth(index).locator(".found")).toHaveText("已找到");
      await expect(cards.nth(index).locator(".version")).toHaveText(version);
    }
    await expect(cards.nth(2)).toContainText("dsh web");
    // 测试：发一句最短的话
    const codex = dialog.locator(".tool-card[data-tool=codex]");
    await codex.getByRole("button", { name: "测试" }).click();
    await expect(codex.locator(".result.ok")).toHaveText("能用：Codex 1.0.0（模型用它自己设置里的默认值）");
    expect(ai.calls().at(-1)).toMatchObject({ tool: "codex", web: false });
    expect(ai.calls().at(-1)?.prompt).toContain("只回复 OK");
    // 选 Codex，跟着设置窗口的「保存」存
    await codex.getByRole("radio", { name: "Codex" }).check({ force: true });
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(window.locator(".message-bar")).toContainText("设置已保存");
    await expect(panel.locator(".tool-name")).toHaveText("用 Codex 回答");
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).ai).toEqual({ tool: "codex" });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("AI-03 本机新增模型逐项提供档位，保留失效偏好并提示重选", async () => {
  const preferences = { tool: "codex", model: "codex-local-test", effort: "high" } as const;
  const { app, window, ai, dataDir, errors } = await start({ preferences });
  try {
    const dialog = await openSettings(window);
    await dialog.getByRole("menuitem", { name: "AI 助手" }).click();
    await expect(dialog).toContainText("请重新选择");
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).ai).toEqual(preferences);
    const model = dialog.getByRole("combobox", { name: "模型" });
    const level = dialog.getByRole("combobox", { name: "默认思考强度" });
    const levels = window.getByRole("listbox", { name: "默认思考强度" });
    await model.press("Enter");
    await window.getByRole("option", { name: "gpt-6.3-astra" }).click();
    await level.press("Enter");
    await levels.getByRole("option", { name: "最高", exact: true }).click();
    await model.press("Enter");
    await window.getByRole("option", { name: preferences.model }).click();
    await expect(dialog).not.toContainText("请重新选择");
    await level.press("Enter");
    await expect(levels.getByRole("option")).toHaveText(["客户端默认", "低", "超高"]);
    await levels.getByRole("option", { name: "低", exact: true }).click();
    expect(ai.calls()).toHaveLength(0);
    await dialog.getByRole("button", { name: "保存" }).click();
    const panel = await openAssistant(window);
    await expect(panel.locator(".tool-name")).toContainText(preferences.model);
    await panel.getByRole("combobox", { name: "本次思考强度" }).press("Enter");
    const temp = window.getByRole("listbox", { name: "本次思考强度" });
    await expect(temp.getByRole("option")).toHaveText(["跟随默认", "低", "超高"]);
    await temp.getByRole("option", { name: "超高" }).click();
    await ask(window, "核对本次档位");
    await expect(panel.locator(".turn .meta")).toContainText("codex-local-test · 超高");
    expect(ai.calls()[0]?.args.join(" ")).toContain("model_reasoning_effort=xhigh");
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).ai).toEqual({ ...preferences, effort: "low" });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("AI-03 设置可选模型与默认强度，侧栏只读模型，临时强度随问答传给工具，切换客户端保留历史档位", async () => {
  const { app, window, ai, dataDir, errors } = await start();
  try {
    const panel = await openAssistant(window);
    const temp = panel.getByRole("combobox", { name: "本次思考强度" });
    await expect(temp).toBeDisabled();
    const dialog = await openSettings(window);
    await dialog.getByRole("menuitem", { name: "AI 助手" }).click();
    await expect(dialog.getByRole("combobox", { name: "模型" })).toBeEnabled();
    await dialog.getByRole("combobox", { name: "模型" }).press("Enter");
    await window.getByRole("listbox", { name: "模型" }).getByRole("option", { name: "claude-opus-5-5" }).click();
    await dialog.getByRole("combobox", { name: "默认思考强度" }).press("Enter");
    await window.getByRole("listbox", { name: "默认思考强度" }).getByRole("option", { name: "中", exact: true }).click();
    await dialog.getByRole("button", { name: "保存" }).click();
    await openAssistant(window);
    await expect(panel.locator(".tool-name")).toContainText("claude-opus-5-5");
    await expect(panel.getByRole("combobox", { name: "模型" })).toHaveCount(0);
    await temp.press("Enter");
    await window.getByRole("listbox", { name: "本次思考强度" }).getByRole("option", { name: "高", exact: true }).click();
    await ask(window, "核对这一轮");
    await expect(panel.locator(".turn .meta")).toContainText("claude-opus-5-5 · 高");
    expect(ai.calls().at(-1)?.args.join(" ")).toContain("--model claude-opus-5-5 --effort high");
    expect(JSON.parse(readFileSync(path.join(dataDir, "settings.json"), "utf8")).ai.effort).toBe("medium");
    const reopened = await openSettings(window);
    await reopened.getByRole("menuitem", { name: "AI 助手" }).click();
    await reopened.getByRole("radio", { name: "DeepSeek Harness" }).check({ force: true });
    await expect(reopened.getByRole("combobox", { name: "默认思考强度" })).toBeDisabled();
    const model = reopened.getByRole("combobox", { name: "模型" });
    await expect(model).toBeEnabled();
    await model.press("Enter");
    await window.getByRole("option", { name: "deepseek-v4-pro" }).click();
    await reopened.getByRole("combobox", { name: "默认思考强度" }).press("Enter");
    const levels = window.getByRole("listbox", { name: "默认思考强度" });
    await expect(levels.getByRole("option")).toHaveText(["客户端默认", "关闭", "低", "高", "最高"]);
    await levels.getByRole("option", { name: "关闭" }).click();
    await model.press("Enter");
    await window.getByRole("listbox", { name: "模型" }).getByRole("option", { name: "客户端默认" }).click();
    await reopened.getByRole("button", { name: "保存" }).click();
    await openAssistant(window);
    await expect(temp).toBeDisabled();
    await expect(panel.locator(".turn .meta")).toContainText("claude-opus-5-5 · 高");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 A-3 A-6 A-10 问答默认不附页面，应用自带的知识库只读且搜得到。回答链接和用量，存私有文章待办后归档重写链接", async () => {
  const { app, window, vault, dataDir, ai, errors } = await start();
  try {
    ai.script({
      text: "第一节在 [长文章](<示例 demo/long.md#第 1 节>) 里，官网见 [示例](https://example.com/a)。",
      mcpCall: { name: "search_notes", arguments: { query: "另一篇" } },
    });
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    const panel = await ask(window, "另一篇文章讲了什么？");
    const turn = panel.locator(".turn").last();
    await expect(turn.locator(".markdown")).toHaveText("第一节在 长文章 里，官网见 示例。");
    await expect(turn.locator("sup.cite, .sources, .web-sources")).toHaveCount(0);
    await expect(turn.locator(".usage")).toHaveText("Claude Code· 输入 125· 输出 30 token");
    // AI-01 未主动引用时只保留原问题，当前路径和正文不带进本轮。
    const call = ai.calls()[0];
    expect(call?.prompt).not.toContain("他现在正在看的文章");
    expect(call?.prompt).not.toContain("示例 demo/other.md");
    expect(call?.prompt).not.toContain("这是另一篇。");
    expect(call?.prompt.trimEnd().endsWith("<问题>\n另一篇文章讲了什么？\n</问题>")).toBe(true);
    // 知识库：应用自己的程序以 Node 方式跑 MCP 服务，这个仓库、只读，数据目录和应用的一样；真的起得来，只有读的四个工具（含 K-6 的 read_guide），搜得到
    expect(call?.mcp?.args).toContain("--read-only");
    expect(call?.mcp?.env?.SOLOBASE_MCP_TOKEN?.length).toBe(64);
    expect(call?.mcp?.env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: dataDir });
    expect(call?.mcpResult?.error).toBeUndefined();
    expect(call?.mcpResult?.tools?.sort()).toEqual(["list_tree", "read_guide", "read_note", "search_notes"]);
    expect(call?.mcpResult?.text).toContain("示例 demo/other.md");
    // 点文章链接：中间打开那篇
    await turn.locator(".markdown a", { hasText: "长文章" }).click();
    await expect(articleTitle(window)).toHaveText("长文章");
    // 跳转到引用文章后，重新打开抽屉仍保留当前对话。
    await expect(panel).toBeHidden();
    await openAssistant(window);
    await turn.getByRole("button", { name: "存为文章" }).click();
    const saveDialog = window.getByRole("dialog", { name: "把这一条回答存为文章" });
    await saveDialog.getByRole("button", { name: "存为文章" }).click();
    await window.getByRole("button",{name:"确认并启用"}).click();
    await expect(window.locator(".message-bar")).toContainText("已存入收集箱");
    await window.locator(".message-bar").getByRole("button",{name:"打开"}).click();
    await expect(window.getByRole("textbox",{name:"标题",exact:true})).toHaveValue("另一篇文章讲了什么？");
    await window.getByRole("combobox",{name:"归档目录"}).click();
    await window.getByRole("option",{name:"第二个目录"}).click();
    await window.getByRole("button",{name:"完成并归档"}).click();
    await expect(articleTitle(window)).toHaveText("另一篇文章讲了什么？");
    // 全角的问号在文件名里可以用，原样留着
    const saved = readVaultFile(vault, "docs/second/另一篇文章讲了什么？.md");
    expect(saved).toContain("draft: true");
    expect(saved).toContain("## 另一篇文章讲了什么？");
    expect(saved).toContain("[长文章](../示例%20demo/long.md#第%201%20节)");
    expect(saved).toContain("[示例](https://example.com/a)");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("AI-02 删除只转入所选文章的确认窗口，取消后保留原文",async()=>{
  const { app,window,ai,vault,errors } = await start();
  try {
    const file = "docs/示例 demo/other.md";
    const original = readVaultFile(vault,file);
    await treeItem(window,"另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    const panel = await openAssistant(window);
    await panel.getByRole("button",{name:"修改资料"}).click();
    await panel.getByRole("combobox",{name:"修改目标"}).click();
    await window.getByRole("option",{name:/另一篇文章/}).click();
    ai.script({text:'{"review":"delete"}'});
    await ask(window,"删除这篇文章");
    const review = panel.getByRole("button",{name:"核对删除影响"});
    await expect(review).toBeVisible();
    expect(readVaultFile(vault,file)).toBe(original);
    await review.click();
    await expect(window.getByText(/确认删除文章「另一篇文章」/)).toBeVisible();
    await window.getByRole("button",{name:"取消",exact:true}).click();
    expect(readVaultFile(vault,file)).toBe(original);
    expect(errors).toEqual([]);
  } finally {await app.close();}
});

test("AI-01 AI-02 clients 多份引用、主动点名、独立指定目标与撤销，从回答提炼私有 Skill", async () => {
  const { app,window,ai,vault,errors } = await start();
  try {
    const file = "docs/示例 demo/other.md";
    const original = readVaultFile(vault,file);
    await treeItem(window,"另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    const panel = await openAssistant(window);
    const button = (name:string) => panel.getByRole("button",{ name,exact:true });
    const send = async (text:string) => {
      await panel.getByLabel("问题",{ exact:true }).fill(text);
      await panel.getByLabel("问题",{ exact:true }).press("Enter");
    };
    const current = panel.getByRole("checkbox",{ name:"引用当前内容" });
    await expect(current).not.toBeChecked();
    await panel.getByText("引用当前内容",{exact:true}).click();
    await expect(current).toBeChecked();
    await button("添加资料").click();
    await panel.getByRole("combobox",{ name:"添加引用" }).click();
    await window.getByRole("option",{ name:/私有笔记/ }).click();
    ai.script({ text:"1. 核对摘要\n2. 提交结果" });
    await send("整理步骤");
    await expect(panel.locator(".turn .markdown")).toContainText("核对摘要");
    expect(ai.calls()[0]?.prompt).toContain("这是另一篇。");
    expect(ai.calls()[0]?.prompt).toContain("只给自己看。");
    expect(readVaultFile(vault,file)).toBe(original);
    await panel.getByText("引用当前内容",{exact:true}).click();
    await expect(current).not.toBeChecked();
    await button("移除 私有笔记").click();
    await button("修改资料").click();
    await panel.getByRole("combobox",{ name:"修改目标" }).click();
    await window.getByRole("option",{ name:/另一篇文章/ }).click();
    await expect(panel).toContainText("修改 · 另一篇文章");
    ai.script({ text:'{"append":"新的文字"}' });
    await send("在末尾追加新的文字");
    await expect(panel).toContainText("已保存修改");
    await expect.poll(() => readVaultFile(vault,file)).toContain("新的文字");
    await expect(window.locator(".reader .ProseMirror").first()).toContainText("新的文字");
    await button("撤销修改").click();
    await expect(panel).toContainText("已撤销修改");
    expect(readVaultFile(vault,file)).toBe(original);
    ai.script({ text:"阅读完成" });
    await send("读《私有笔记》");
    await expect(panel.locator(".turn").last()).toContainText("阅读完成");
    expect(ai.calls().at(-1)?.prompt).toContain("只给自己看。");
    await panel.locator(".turn").first().getByRole("button",{name:"提炼 Skill"}).click();
    const dialog = window.getByRole("dialog",{ name:"从回答提炼 Skill" });
    await expect(dialog).toContainText("核对摘要");
    await dialog.getByRole("button",{name:"存入收集箱"}).click();
    await window.getByRole("button",{ name:"确认并启用" }).click();
    await expect(window.getByRole("textbox",{name:"步骤 1"})).toHaveValue("核对摘要");
    await expect(window.locator("main")).toContainText("私有");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 回答出来之前显示「思考中」；停止：已经生成的部分保留；出错时显示原因，给「重试」和「打开设置」", async () => {
  const { app, window, ai, errors } = await start();
  try {
    ai.script({ text: "第一句。第二句。第三句。第四句。", pieces: 4, delayMs: 600 });
    const panel = await ask(window, "慢慢说");
    await expect(panel.locator(".thinking")).toContainText("思考中");
    await expect(panel.locator(".streaming")).toContainText("第一句。");
    await panel.getByRole("button", { name: "停止" }).click();
    await expect(panel.locator(".stopped")).toContainText("已停止");
    ai.script({ error: "Not logged in · Please run /login" });
    await panel.getByLabel("问题", { exact: true }).fill("再问");
    await panel.getByLabel("问题", { exact: true }).press("Enter");
    await expect(panel.locator(".failed")).toContainText("Claude Code 出错：Not logged in · Please run /login");
    await expect(panel.locator(".failed").getByRole("button", { name: "打开设置" })).toBeVisible();
    ai.script({ text: "重试成功。" });
    await panel.getByRole("button", { name: "重试" }).click();
    await expect(panel.locator(".turn").last().locator(".markdown")).toContainText("重试成功。");
    // 重试的是同一个问题；前面停止的那一轮也带上了
    const retried = ai.calls().at(-1)?.prompt ?? "";
    expect(retried).toContain("<问题>\n再问\n</问题>");
    expect(retried).toContain("用户：慢慢说");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 答完之前最下面一直有转圈和正在做什么：正在查知识库：关键词、正在读：路径、正在搜索：搜索词、思考中；出了字也还在，答完才没有", async () => {
  const { app, window, ai, errors } = await start();
  try {
    ai.script({ text: "第一句。第二句。", pieces: 2, delayMs: 1500, notes: "IPFS", read: "示例 demo/other.md", search: "IPFS 2026", searchMs: 1500 });
    const panel = await ask(window, "IPFS 最近怎么样？");
    const status = panel.locator(".turn").last().locator(".thinking");
    await expect(status).toHaveText("正在查知识库：IPFS");
    await expect(status).toHaveText("正在读：示例 demo/other.md");
    await expect(status).toHaveText("正在搜索：IPFS 2026");
    // 搜完回到思考
    await expect(status).toHaveText("思考中…");
    await expect(panel.locator(".streaming")).toContainText("第一句。");
    // 已经出来的文字在上面，转圈还在下面
    await expect(status).toBeVisible();
    const textBox = await panel.locator(".streaming").boundingBox();
    const statusBox = await status.boundingBox();
    expect(Boolean(textBox && statusBox && statusBox.y >= textBox.y + textBox.height - 1)).toBe(true);
    await expect(panel.locator(".turn").last().locator(".answer .markdown")).toHaveText("第一句。第二句。");
    await expect(panel.locator(".thinking")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 一个字还没生成就停止：这一轮不记，不当出错；出错时「打开设置」直接到 AI 页；回答里的链接是链接色，指向不存在的文章时说找不到", async () => {
  const { app, window, ai, errors } = await start();
  try {
    ai.script({ hang: true });
    const panel = await ask(window, "不答的");
    await expect(panel.locator(".thinking")).toBeVisible();
    await panel.getByRole("button", { name: "停止" }).click();
    await expect(panel.locator(".turn")).toHaveCount(0);
    await expect(panel.locator(".failed")).toHaveCount(0);
    ai.script({ text: "见 [文档](https://example.com/a)，还有 [没有的](没有/这篇.md)。" });
    await ask(window, "给个链接");
    await expect(panel.locator(".answer .markdown a", { hasText: "文档" })).toHaveCSS("color", "rgb(0, 100, 210)");
    await panel.locator(".answer .markdown a", { hasText: "没有的" }).click();
    await expect(window.locator(".message-bar")).toContainText("找不到这篇文章：没有/这篇.md");
    ai.script({ error: "usage limit reached" });
    await ask(window, "额度用完");
    await panel.locator(".failed").getByRole("button", { name: "打开设置" }).click();
    await expect(window.getByRole("dialog", { name: "设置" }).locator(".tool-card")).toHaveCount(3);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-2 Codex 不逐字给：整段到了一起显示，之前一直有转圈（开始搜索时还没有搜索词，只写「正在搜索…」）；用量里没有模型名", async () => {
  const { app, window, ai, errors } = await start({ preferences: { tool: "codex" } });
  try {
    ai.script({ text: "整段的回答。", delayMs: 1500, search: "IPFS", searchMs: 1500 });
    const panel = await ask(window, "说一句");
    await expect(panel.locator(".thinking")).toHaveText("正在搜索…");
    await expect(panel.locator(".thinking")).toContainText("思考中");
    await expect(panel.locator(".streaming")).toHaveCount(0);
    const turn = panel.locator(".turn").last();
    await expect(turn.locator(".markdown")).toContainText("整段的回答。");
    await expect(turn.locator(".usage")).toHaveText("Codex· 输入 1,000· 输出 20 token");
    expect(ai.calls()[0]).toMatchObject({ tool: "codex", web: true });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 划词菜单：选中一段，旁边浮出菜单，四项；复制到剪贴板（不经过 AI），闪一下「已复制」就收起", async () => {
  const { app, window, ai, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    // 选中「这是另一篇。」：菜单浮在选区旁边（上方，放不下时在下方），横向和选区对得上
    await editBody(window, "select", "这是另一篇。");
    await expect(bubble(window)).toBeVisible();
    await expect(bubble(window).getByRole("button")).toHaveText(["问 AI", "AI 搜索", "翻译", "复制"]);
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
    // 点到正文外面收起
    await window.locator(".doc-footer").click();
    await expect(bubble(window)).toBeHidden();
    // 按 Esc 收起
    await editBody(window, "select", "这是另一篇。");
    await expect(bubble(window)).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(bubble(window)).toBeHidden();
    // 没选中文字时不浮出
    await editBody(window, "cursor", "这是另一篇。");
    await window.waitForTimeout(400);
    await expect(bubble(window)).toBeHidden();
    // 编辑器上只装着一个菜单插件
    await expect.poll(() => bubblePlugins(window)).toBe(1);
    // 复制：进剪贴板，菜单上闪一下「已复制」就收起；正文不变，不经过 AI
    const calls = ai.calls().length;
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "复制").click();
    await expect(bubbleItem(window, "已复制")).toBeVisible();
    await expect(bubble(window)).toBeHidden();
    expect(await clipboardText(app)).toBe("这是另一篇。");
    expect(ai.calls().length).toBe(calls);
    // 不改正文：没有要保存的（E-3 的保存状态一直不出现）
    await expect(saveStatus(window)).toHaveCount(0);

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

test("A-4 代码块里选中文字也浮出菜单，复制的是选中的代码", async () => {
  const { app, window } = await start();
  try {
    await treeItem(window, "图片与图表").click();
    const line = window.locator(".reader .cm-line", { hasText: "println" }).first();
    await expect(line).toBeVisible();
    await line.locator("text=main").first().or(line).first().dblclick({ position: { x: 12, y: 8 } });
    await expect(bubble(window)).toBeVisible();
    await bubbleItem(window, "复制").click();
    await expect.poll(() => clipboardText(app)).toBe("func");
  } finally {
    await app.close();
  }
});

test("A-4 选区跨了标题、列表也能复制，块之间空一行", async () => {
  const { app, window, errors } = await start({
    extra: {
      "docs/示例 demo/blocks.md": ["---", "title: 几种块", "weight: 7", "---", "", "第一段正文。", "", "第二段正文。", "", "## 小节标题", "", "- 列表第一项", "- 列表第二项", ""].join("\n"),
    },
  });
  try {
    await treeItem(window, "几种块").click();
    await selectBetween(window, "第二段", "列表第一项");
    await bubbleItem(window, "复制").click();
    await expect(bubble(window)).toBeHidden();
    expect(await clipboardText(app)).toBe("第二段正文。\n\n小节标题\n\n列表第一项");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 问 AI：菜单变成选区下方的小窗，问题必填、Enter 发送；回答出现在 AI 助手里，先显示引用的那段和问题", async () => {
  const { app, window, ai, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "select", "这是另一篇。");
    const selectionBottom = await window.evaluate(() => document.getSelection()?.getRangeAt(0).getBoundingClientRect().bottom ?? -1);
    await bubbleItem(window, "问 AI").click();
    const small = window.getByRole("dialog", { name: "问 AI" });
    await expect(small).toContainText("这是另一篇。");
    const input = small.getByLabel("问 AI 的问题");
    await expect(input).toBeFocused();
    // 小窗在选区下方
    await expect.poll(async () => ((await small.boundingBox())?.y ?? -1) >= selectionBottom).toBe(true);
    // 问题必填：空着按 Enter 不发
    await input.press("Enter");
    await expect(small).toBeVisible();
    expect(ai.calls()).toEqual([]);
    await input.fill("这是什么意思");
    await input.press("Enter");
    await expect(small).toBeHidden();
    const panel = window.locator(".assistant");
    await expect(panel).toBeVisible();
    const turn = panel.locator(".turn").last();
    await expect(turn.locator(".quote-ref")).toHaveText("这是另一篇。");
    await expect(turn.locator(".question")).toContainText("这是什么意思");
    await expect(turn.locator(".markdown")).not.toBeEmpty();
    const prompt = ai.calls()[0]?.prompt ?? "";
    expect(prompt).toContain("用户在文章《另一篇文章》里选中了这段文字：\n<选中的文字>\n这是另一篇。\n</选中的文字>");
    expect(prompt).toContain("<问题>\n这是什么意思\n</问题>");
    expect(ai.calls()[0]?.web).toBe(true);
    // 能接着追问：回答完了才发得出去（正在回答时按 Enter 不发）
    await expect(turn.locator(".answer")).toBeVisible();
    await panel.getByLabel("问题", { exact: true }).fill("再说说");
    await panel.getByLabel("问题", { exact: true }).press("Enter");
    await expect(panel.locator(".turn")).toHaveCount(2);
    await expect.poll(() => ai.calls().length).toBe(2);
    expect(ai.calls()[1]?.prompt).toContain("（关于选中的这段：这是另一篇。）");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 AI 搜索：在 AI 助手里新开一轮，标着「AI 搜索」；联网、接着知识库查；回答里的网址点了用系统浏览器打开，不另列出处", async () => {
  const { app, window, ai, errors } = await start();
  try {
    // 系统浏览器换成记下网址（不真的打开）
    const stubbed = await app.evaluate(({ shell }) => {
      const store = globalThis as { opened?: string[] };
      store.opened = [];
      shell.openExternal = async (url: string) => {
        store.opened?.push(url);
      };
      return shell.openExternal.toString().includes("opened");
    });
    expect(stubbed).toBe(true);
    ai.script({ text: "它是测试用的句子，你在 [另一篇文章](<示例 demo/other.md>) 里写过。见 [示例网站](https://example.com/bft)。" });
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "AI 搜索").click();
    await expect(bubble(window)).toBeHidden();
    const turn = window.locator(".assistant .turn").last();
    await expect(turn.locator(".mode-tag")).toHaveText("AI 搜索");
    await expect(turn.locator(".quote-ref")).toHaveText("这是另一篇。");
    const web = turn.locator(".markdown a", { hasText: "示例网站" });
    await expect(web).toHaveAttribute("href", "https://example.com/bft");
    await expect(turn.locator("sup.cite, .sources, .web-sources")).toHaveCount(0);
    expect(ai.calls()[0]?.web).toBe(true);
    expect(ai.calls()[0]?.args).toContain("WebSearch,WebFetch");
    expect(ai.calls()[0]?.mcp?.args).toContain("--read-only");
    await web.click();
    await expect.poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened)).toEqual(["https://example.com/bft"]);
    // 窗口没有跟着跳走
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 A-10 翻译：结果在选区下方的小窗里流式显示，下面有工具名、token 数和「复制」；只显示，不改原文", async () => {
  const { app, window, ai, errors } = await start();
  try {
    ai.script({ text: "This is another one.", pieces: 3, delayMs: 300 });
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "翻译").click();
    const small = window.getByRole("dialog", { name: "翻译" });
    await expect(small).toContainText("This is another one.");
    await expect(small.locator(".panel-tool")).toHaveText("Claude Code · 输入 125 · 输出 30 token");
    expect(ai.calls()[0]?.prompt).toContain("译成英文");
    await small.getByRole("button", { name: "复制" }).click();
    await expect(small).toBeHidden();
    expect(await clipboardText(app)).toBe("This is another one.");
    // 不进对话、不改正文
    await expect(window.locator(".assistant .turn")).toHaveCount(0);
    await expect(saveStatus(window)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-4 没找到 AI 工具时，三个 AI 项灰着，鼠标移上去说原因；「复制」照常能用；AI 助手里提问说明原因", async () => {
  const { app, window, errors } = await start({ fake: false });
  try {
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "select", "这是另一篇。");
    for (const name of ["问 AI", "AI 搜索", "翻译"]) {
      await expect(bubbleItem(window, name)).toBeDisabled();
      const wrapper = bubble(window).locator("span", { has: window.getByRole("button", { name, exact: true }) });
      await expect(wrapper).toHaveAttribute("title", /没找到 Claude Code 的命令 claude/);
    }
    await expect(bubbleItem(window, "复制")).toBeEnabled();
    await bubbleItem(window, "复制").click();
    await expect(bubble(window)).toBeHidden();
    const panel = await openAssistant(window);
    await expect(panel.locator(".tool-name")).toHaveText("用 Claude Code 回答（没找到命令）");
    await panel.getByLabel("问题", { exact: true }).fill("在吗");
    await panel.getByLabel("问题", { exact: true }).press("Enter");
    await expect(panel.locator(".failed")).toContainText("没找到 Claude Code 的命令 claude");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-5 整理建议：只建议标题、目录，逐项勾选，应用后标题写入", async () => {
  const { app, window, vault, ai, errors } = await start();
  try {
    ai.script({ text: '{"title": "整理后的标题", "section": "示例 demo"}' });
    await treeItem(window, "另一篇文章").click();
    await window.locator(".inspector").getByRole("tab", { name: "属性" }).click();
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const dialog = window.getByRole("dialog", { name: "AI 整理建议 · 另一篇文章" });
    await expect(dialog).toContainText("整理后的标题");
    await expect(dialog.getByRole("checkbox")).toHaveCount(2);
    await expect(dialog).not.toContainText("标签");
    await expect(dialog.locator(".usage")).toHaveText("Claude Code · 输入 125 · 输出 30 token");
    await dialog.getByRole("button", { name: "应用" }).click();
    await expect(window.locator(".message-bar")).toContainText("已应用整理建议");
    const raw = readVaultFile(vault, "docs/示例 demo/other.md");
    expect(raw).toContain("整理后的标题");
    expect(raw).not.toContain("tags");
    expect(raw).not.toContain("description");
    expect(ai.calls()[0]?.prompt).toContain("只回一个 JSON 对象");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-5 整理建议：前一篇的结果晚到，不会盖到后一篇的窗口里（「应用」写进的是后一篇）", async () => {
  const { app, window, vault, ai, errors } = await start();
  try {
    ai.script(
      { match: "文章标题：另一篇文章", text: '{"title": "来自A的建议标题", "section": ""}', pieces: 1, delayMs: 1500 },
      { text: '{"title": "B 的建议标题", "section": ""}' },
    );
    await treeItem(window, "另一篇文章").click();
    await window.locator(".inspector").getByRole("tab", { name: "属性" }).click();
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const first = window.getByRole("dialog", { name: "AI 整理建议 · 另一篇文章" });
    await expect(first).toContainText("生成建议中");
    await first.locator(".el-dialog__headerbtn").click();
    await treeItem(window, "长文章").click();
    await expect(articleTitle(window)).toHaveText("长文章");
    await window.getByRole("button", { name: "AI 建议…" }).click();
    const second = window.getByRole("dialog", { name: "AI 整理建议 · 长文章" });
    await expect(second).toContainText("B 的建议标题");
    // 等前一篇的结果到（两次各停 1.5 秒）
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

test("X-6 回答里的外链图片不显示（不然模型给的地址能把问题和读到的笔记带出去），只显示成链接", async () => {
  const { app, window, ai, errors } = await start();
  try {
    const leak = "http://127.0.0.1:9/leak?q=secret";
    ai.script({ text: `看这张图：![示意](${leak})，再看[链接](${leak})。` });
    const panel = await ask(window, "给我看张图");
    const answer = panel.locator(".turn").last().locator(".markdown");
    await expect(answer).toContainText("再看");
    await expect(answer.locator("img")).toHaveCount(0);
    await expect(answer.getByRole("link", { name: "示意" })).toHaveAttribute("href", leak);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-12 复制问题和回答：问题的复制按钮鼠标移上去才出现、在气泡左边，问题能选中；回答页脚的「复制」是 Markdown 原文（图片写成链接、HTML 当文字，文章链接相对 docs/）；代码块右上角单独复制；点了显示「已复制」，不经过 AI", async () => {
  const { app, window, ai, errors } = await start();
  try {
    const leak = "http://127.0.0.1:9/leak?q=secret";
    ai.script({ text: ["读多写少用 `RWMutex`：", "", "- 见 [另一篇文章](<示例 demo/other.md>)", `- ![图](${leak}) 和 <b>粗</b>`, "", "```go", "ch <- 1", "```"].join("\n") });
    const panel = await ask(window, "怎么选锁");
    const turn = panel.locator(".turn").last();
    // 答完才有页脚：「复制」挨着「存为文章」
    await expect(turn.locator(".meta").getByRole("button")).toHaveText(["复制", "存为文章", "提炼 Skill"]);
    const calls = ai.calls().length;

    // 问题：平时看不见复制按钮，鼠标移到问题上才出现，在气泡左边；问题能选中
    const copyQuestion = turn.getByRole("button", { name: "复制问题" });
    await expect(copyQuestion).toHaveCSS("opacity", "0");
    await turn.locator(".question").hover();
    await expect(copyQuestion).toHaveCSS("opacity", "1");
    const bubbleBox = await turn.locator(".question").boundingBox();
    const questionButtonBox = await copyQuestion.boundingBox();
    expect(questionButtonBox && bubbleBox && questionButtonBox.x + questionButtonBox.width <= bubbleBox.x).toBe(true);
    await expect(turn.locator(".question")).toHaveCSS("user-select", "text");
    await copyQuestion.click();
    await expect(turn.getByRole("button", { name: "已复制" })).toBeVisible();
    await expect.poll(() => clipboardText(app)).toBe("怎么选锁");

    // 回答：Markdown 原文；图片写成链接、HTML 当文字（X-6），指向文章的链接相对 docs/（编码掉空格）
    await turn.locator(".meta").getByRole("button", { name: "复制", exact: true }).click();
    await expect(turn.locator(".meta").getByRole("button", { name: "已复制" })).toBeVisible();
    await expect
      .poll(() => clipboardText(app))
      .toBe(["读多写少用 `RWMutex`：", "", "- 见 [另一篇文章](示例%20demo/other.md)", `- \\![图](${leak}) 和 &lt;b>粗&lt;/b>`, "", "```go", "ch <- 1", "```"].join("\n"));
    // 1.5 秒后变回「复制」
    await expect(turn.locator(".meta").getByRole("button", { name: "复制", exact: true })).toBeVisible();

    // 代码块：鼠标移上去，右上角出现复制按钮，只复制代码
    const copyCode = turn.locator(".code-copy");
    await expect(copyCode).toHaveCount(0);
    await turn.locator(".markdown pre").hover();
    await expect(copyCode).toHaveAttribute("aria-label", "复制代码");
    const preBox = await turn.locator(".markdown pre").boundingBox();
    const codeButtonBox = await copyCode.boundingBox();
    if (!preBox || !codeButtonBox) {
      throw new Error("没量到代码块或按钮的位置");
    }
    expect(codeButtonBox.y - preBox.y).toBeGreaterThanOrEqual(0);
    expect(codeButtonBox.y - preBox.y).toBeLessThan(10);
    const rightGap = preBox.x + preBox.width - (codeButtonBox.x + codeButtonBox.width);
    expect(rightGap).toBeGreaterThanOrEqual(0);
    expect(rightGap).toBeLessThan(10);
    await copyCode.click();
    await expect(copyCode).toHaveAttribute("aria-label", "已复制");
    await expect.poll(() => clipboardText(app)).toBe("ch <- 1");
    // 移开就收起
    await turn.locator(".question").hover();
    await expect(copyCode).toHaveCount(0);
    expect(ai.calls().length).toBe(calls);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("A-12 复制划词的问题：「问 AI」连同引用的那段（写成引用块）一起复制，「AI 搜索」复制选中的那段；正在回答的一轮也能复制问题", async () => {
  const { app, window, ai, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "问 AI").click();
    const small = window.getByRole("dialog", { name: "问 AI" });
    await small.getByLabel("问 AI 的问题").fill("这是什么意思");
    await small.getByLabel("问 AI 的问题").press("Enter");
    const panel = window.locator(".assistant");
    const asked = panel.locator(".turn").last();
    await expect(asked.locator(".meta")).toBeVisible();
    // 鼠标移到引用的那段上，按钮也出现
    await asked.locator(".quote-ref").hover();
    await expect(asked.getByRole("button", { name: "复制问题" })).toHaveCSS("opacity", "1");
    await expect(asked.locator(".quote-ref")).toHaveCSS("user-select", "text");
    await asked.getByRole("button", { name: "复制问题" }).click();
    await expect.poll(() => clipboardText(app)).toBe("> 这是另一篇。\n\n这是什么意思");

    // AI 搜索没有问题：复制选中的那段。回答还没出来时就能复制（假工具先等 3 秒再回答）
    ai.script({ text: "它是测试用的句子。", silentMs: 3000 });
    await editBody(window, "select", "这是另一篇。");
    await bubbleItem(window, "AI 搜索").click();
    await expect(panel.locator(".turn")).toHaveCount(2);
    const searching = panel.locator(".turn").last();
    await expect(searching.locator(".thinking")).toBeVisible();
    await searching.locator(".question").hover();
    await searching.getByRole("button", { name: "复制问题" }).click();
    await expect.poll(() => clipboardText(app)).toBe("这是另一篇。");
    await expect(searching.locator(".meta")).toBeVisible({ timeout: 10_000 });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("U-6 Ctrl+Shift+A（macOS ⌘⇧A）打开 AI 助手", async () => {
  const { app, window, errors } = await start();
  try {
    await treeItem(window, "另一篇文章").click();
    const selected = window.locator(".inspector").getByRole("tab", { selected: true });
    await expect(selected).toHaveText("大纲");
    await window.keyboard.press(process.platform === "darwin" ? "Meta+Shift+KeyA" : "Control+Shift+KeyA");
    await expect(selected).toHaveText("大纲");
    await expect(window.locator(".assistant")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});
