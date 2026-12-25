import { expect, test, type Page, type ElectronApplication } from "@playwright/test";
import { createServer } from "node:http";
import { makeFakeAiTool } from "./fakeAi.ts";
import { RESOURCE_SAMPLE } from "./resourceSample.ts";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir, writeVaultFile } from "./launch.ts";
import { openOriginals, paletteInput, resizeWindow, treeItem } from "./ui.ts";

async function setup(run: (page: Page, app:ElectronApplication) => Promise<void>, env: Record<string, string> = {}): Promise<void> {
  const vault = makeFixtureVault();
  const article = "---\ntitle: 旧收藏\n---\n## 研发\n- [示例链接](" + RESOURCE_SAMPLE.bookmark.url + ")\n";
  if (env.SOLOLOG_GITHUB_ENDPOINT) writeVaultFile(vault, "docs/second/import.md", article);
  const data = makeDataDir(vault);
  const { app, window, errors } = await launch(data, env);
  try {
    await resizeWindow(app, window, 1340, 850);
    await run(window,app);
    if (env.SOLOLOG_GITHUB_ENDPOINT) expect(readVaultFile(vault, "docs/second/import.md")).toBe(article);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
}

function controls(page: Page) {
  const click = async (name: string) => {
    if (["新建工具","新建 Agent","新建工作流","添加收藏"].includes(name)) {
      await page.getByRole("button", { name:"新建到指定目录" }).click();
    }
    await page.getByRole("button", { name, exact: true }).click();
  };
  const fill = (name: string, value: string) => page.getByRole("textbox", { name, exact: true }).fill(value);
  return { click, fill };
}

test("WS-07 一级目录和子目录可独立建立，行内新建直接带入归档位置", async () => {
  await setup(async page => {
    const { click, fill } = controls(page);
    await click("工具库");
    await expect(page.getByRole("button", {name:"新建到指定目录"})).toBeVisible();
    await click("新建到指定目录");
    const menu = page.locator(".folder-menu:visible");
    await expect(menu.getByRole("combobox", { name:"新建位置" })).toBeVisible();
    await click("新建目录");
    await fill("目录名称", "设计");
    await click("创建");
    await click("确认并启用");
    await click("在「设计」中新建");
    await expect(menu.getByRole("combobox")).toHaveCount(0);
    await click("新建子目录");
    await expect(menu.getByRole("combobox")).toHaveCount(0);
    await fill("目录名称", "图表");
    await click("创建");
    await click("在「图表」中新建");
    await menu.getByRole("button", {name:"新建工具"}).click();
    await expect(page.getByRole("dialog",{name:"新建工具"})).toContainText("设计 / 图表");
    await expect(page.getByRole("textbox",{name:"归档目录"})).toHaveCount(0);
  });
});

test("WS-07 shell 点击目录定位分支，跨库往返保留卡片详情与阅读位置", async () => {
  await setup(async page => {
    const { click, fill } = controls(page);
    await click("工具库");
    await click("新建工具");
    await click("确认并启用");
    await fill("名称", "格式检查");
    await fill("用途", "检查工具\n".repeat(70));
    await fill("网址", "https://example.org/");
    await expect(page.getByRole("textbox", {name:"使用方法"})).toHaveCount(0);
    await fill("归档目录", "开发/核对");
    await click("完成并归档");
    await treeItem(page,"核对").click();
    await expect(page.locator("main h1")).toHaveText("核对");
    await page.locator("main").getByRole("button",{name:"格式检查",exact:true}).click();
    await expect(page.locator("main")).toContainText("关联资源");
    await click("能力库");
    await click("后退");
    await expect(page.getByRole("textbox",{name:"名称",exact:true})).toHaveValue("格式检查");
    const area = page.locator("main");
    await area.evaluate(element => { element.scrollTop = 410; });
    await expect.poll(() => area.evaluate(el => el.scrollTop)).toBeGreaterThan(380);
    await click("能力库");
    await click("后退");
    await expect.poll(() => area.evaluate(el => el.scrollTop)).toBeGreaterThan(380);
  });
});

test("RES-01 RES-09 HIST-01 FIND-01 LINK-01 tool lifecycle search relations 网址无需文件，编辑与还原，手工关联", async () => {
  await setup(async page => {
    const { click, fill } = controls(page);
    await click("工具库");
    await click("新建工具");
    await click("确认并启用");
    await fill("名称", "在线画图");
    await fill("用途", RESOURCE_SAMPLE.tool.purpose);
    await click("完成并归档");
    await expect(page.getByRole("textbox", { name: "网址", exact: true })).toBeFocused();
    await fill("网址", RESOURCE_SAMPLE.tool.url);
    await expect(page.getByRole("button", {name:"AI 获取用途"})).toBeVisible();
    await fill("归档目录", "辅助/绘图");
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await click("完成并归档");
    await expect(treeItem(page, "在线画图")).toBeVisible();
    const card = page.locator(".sb-bookmark");
    await expect(card).toContainText(RESOURCE_SAMPLE.tool.purpose);
    await card.locator("p").click();
    const name = page.getByRole("textbox", {name:"名称",exact:true});
    await expect(name).toHaveValue("在线画图");
    await expect(page.getByRole("button",{ name:"编辑", exact:true })).toHaveCount(0);
    await fill("名称", "改名后画图");
    await expect(page.locator("main")).toContainText("已自动保存");
    await expect(treeItem(page, "改名后画图")).toBeVisible();
    await click("版本历史");
    await expect(page.getByRole("dialog")).toContainText("在线画图");
    await click("还原此版本");
    await click("确认还原");
    await expect(name).toHaveValue("在线画图");
    await click("添加关联");
    await page.getByRole("combobox", { name: "关联目标" }).click();
    await page.getByRole("option", { name: /另一篇文章/ }).click();
    await fill("关联原因", "检查图例");
    await click("保存关联");
    await expect(page.locator("main")).toContainText("检查图例");
    await click("首页");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await fill("全局搜索", RESOURCE_SAMPLE.tool.purpose);
    await page.getByRole("textbox", { name: "全局搜索" }).press("Enter");
    await expect(name).toHaveValue("在线画图");
  });
});

test("RES-01 RES-04 RES-05 RES-09 agent workflow 角色能力、工作流交接、移动与本库搜索", async () => {
  await setup(async page => {
    const { click, fill } = controls(page);
    const { agent, workflow } = RESOURCE_SAMPLE;
    await openOriginals(page,"Agents");
    await click("新建 Agent");
    await click("确认并启用");
    await fill("名称", agent.title);
    await fill("职责", agent.role);
    await fill("角色指令", agent.instructions);
    await fill("使用示例", agent.example);
    await page.getByText("读取", { exact: true }).click();
    await click("完成并归档");
    await expect(page.locator("main h1")).toHaveText(agent.title);
    await openOriginals(page,"工作流");
    await click("新建工作流");
    await fill("名称", workflow.title);
    await fill("目标", workflow.goal);
    await fill("初始输入", workflow.input);
    await page.getByRole("combobox", { name: "执行者 1" }).click();
    await page.getByRole("option", { name: new RegExp(agent.title) }).click();
    await fill("动作 1", workflow.steps[0]!.action);
    await fill("输出 1", workflow.steps[0]!.output);
    await click("添加步骤");
    await fill("动作 2", workflow.steps[1]!.action);
    await fill("输出 2", workflow.steps[1]!.output);
    await click("上移步骤 2");
    await expect(page.getByRole("textbox", { name: "动作 1" })).toHaveValue(workflow.steps[1]!.action);
    await click("下移步骤 1");
    await click("完成并归档");
    await expect(page.locator("main h1")).toHaveText(workflow.title);
    await expect(page.locator("main")).toContainText(agent.title);
    await page.locator("main").getByRole("button",{ name:agent.title, exact:true }).click();
    await expect(page.locator("main h1")).toHaveText(agent.title);
    await click("后退");
    await expect(page.locator("main h1")).toHaveText(workflow.title);
    await click("关联资源");
    await expect(page.locator("main")).toContainText(agent.title);
    await page.getByRole("tab", { name: "搜索" }).click();
    await fill("搜索本库", workflow.goal);
    await expect(page.locator(".sidebar")).toContainText(workflow.title);
    await click("工具库");
    await click("新建工具");
    await page.getByText("本地文件", { exact: true }).click();
    await fill("名称", "离线绘图");
    await fill("用途", "制作流程图");
    await fill("适用平台", "Windows");
    await expect(page.getByRole("dialog").getByRole("textbox", { name:/版本|使用方法|输出示例/ })).toHaveCount(0);
    await page.locator('.el-dialog input[type="file"]').setInputFiles({ name: "draw.exe", mimeType: "application/octet-stream", buffer: Buffer.from([0, 42, 22, 0]) });
    await expect(page.getByRole("dialog")).toContainText("draw.exe");
    await click("完成并归档");
    await page.locator(".sb-bookmark").filter({hasText:"离线绘图"}).click();
    await expect(page.getByRole("textbox",{name:"名称", exact:true})).toHaveValue("离线绘图");
    await expect(page.locator("main")).toContainText("draw.exe");
    await expect(page.locator("main")).toContainText("校验值");
    await expect(page.locator("main pre")).toHaveCount(0);
    await click("删除");
    await click("确认删除");
    await expect(page.locator("main")).toContainText("暂无工具");
  });
});

test("RES-07 bookmarks 公开收藏直接入库、重复定位、备注与刷新", async () => {
  const b = RESOURCE_SAMPLE.bookmark;
  const server = createServer((request, response) => {
    if (request.url !== "/repos/" + b.name) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({
      full_name: b.name, id: 7, private: false, description: b.description,
      stargazers_count: b.stars, forks_count: b.forks, language: b.language,
      license: { spdx_id: b.license }, pushed_at: b.pushedAt, html_url: b.url,
    }));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试服务未启动");
  try {
    await setup(async page => {
      const { click, fill } = controls(page);
      await click("开源收藏");
      await click("添加收藏");
      await fill("收藏链接", b.url);
      await expect(page.getByRole("button",{name:"加入收藏"})).toBeDisabled();
      await fill("中文简介", "用于协同绘图");
      await click("加入收藏");
      await click("确认并启用");
      await expect(page.locator(".sb-bookmark")).toContainText("用于协同绘图");
      await page.locator(".sb-bookmark").click();
      await expect(page.locator("main")).toContainText("仓库数据");
      await expect(page.getByRole("button",{name:"编辑",exact:true})).toHaveCount(0);
      await fill("个人备注", "私人记录");
      await fill("简介","自己的中文简介");
      await click("刷新收藏");
      await expect(page.getByRole("textbox",{name:"简介"})).toHaveValue("自己的中文简介");
      await expect(page.getByRole("textbox",{name:"个人备注"})).toHaveValue("私人记录");
      await click("添加收藏");
      await expect(page.getByRole("dialog",{name:"添加收藏"}).getByRole("textbox",{name:"归档目录"})).toHaveValue(b.language);
      await fill("收藏链接", b.url);
      await click("定位已有条目");
      await expect(page.getByRole("textbox",{name:"个人备注"})).toHaveValue("私人记录");
      await click("全部收藏");
      await expect(page.locator(".sb-bookmark")).toHaveCount(1);
      await expect(page.locator(".sb-bookmark")).toContainText(String(b.stars));
      await treeItem(page, b.language).click();
      await expect(page.locator("main h1")).toHaveText(b.language);
      await expect(page.locator(".sb-bookmark")).toContainText(b.name);
      await click("全部收藏");
      await expect(page.locator("main h1")).toHaveText("全部收藏");
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+P" : "Control+Shift+P");
      await paletteInput(page).fill("从旧收藏页导入");
      await paletteInput(page).press("Enter");
      await expect(page.getByRole("dialog", {name:"从旧收藏页导入"})).toContainText("示例链接");
      await expect(page.getByRole("textbox", { name:"仓库链接 1" })).toHaveValue(b.url);
      await click("确认导入");
      await expect(page.getByRole("textbox",{name:"个人备注"})).toHaveValue("私人记录");
    }, { SOLOLOG_GITHUB_ENDPOINT: "http://127.0.0.1:" + address.port });
  } finally {
    server.close();
  }
});

test("RES-01 tool 添加本地工具只传描述线索，生成一次，暂存、归档和编辑保留手写用途", async () => {
  const ai = makeFakeAiTool();
  ai.script({ match:"生成中文卡片简介", text:JSON.stringify({title:"自动标题",description:"自动用途。"}) });
  try {
    await setup(async page => {
      const { click, fill } = controls(page);
      await click("工具库");
      await click("新建工具");
      await click("确认并启用");
      await page.getByText("本地文件", {exact:true}).click();
      await fill("名称", "我的工具");
      await fill("适用平台", "Windows");
      await page.locator('.el-dialog input[type="file"]').setInputFiles({
        name:"example.exe", mimeType:"application/octet-stream", buffer:Buffer.from("private binary"),
      });
      const purpose = page.getByRole("textbox",{name:"用途",exact:true});
      await expect(purpose).toHaveValue("自动用途。", {timeout:10000});
      await expect(page.getByRole("textbox",{name:"名称",exact:true})).toHaveValue("我的工具");
      await fill("用途", "手写用途");
      await click("留在收集箱");
      await click("收集箱");
      await expect(purpose).toHaveValue("手写用途");
      await click("完成并归档");
      await expect(purpose).toHaveValue("手写用途");
      await fill("用途", "修改后");
      await click("首页");
      await expect(page.locator(".sb-home h1")).toHaveText("我的资料");
      await click("工具库");
      await expect(page.locator(".sb-bookmark")).toContainText("修改后");
      const calls = ai.calls().filter(call => call.prompt.includes("生成中文卡片简介"));
      expect(calls).toHaveLength(1);
      expect(calls[0]?.prompt).toContain("example.exe");
      expect(calls[0]?.prompt).not.toContain(Buffer.from("private binary").toString("base64"));
    }, ai.env);
  } finally {
    removeDir(ai.dir);
  }
});
