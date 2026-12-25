import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { launch, makeDataDir, makeFixtureVault, removeDir } from "./launch.ts";
import { SKILL_SAMPLE } from "./skillSample.ts";
import { openOriginals, articleTitle, resizeWindow, treeItem } from "./ui.ts";

async function setup(run: (page: Page, vault: string) => Promise<void>): Promise<void> {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  const { app, window, errors } = await launch(data);
  try {
    await resizeWindow(app, window, 1340, 850);
    await run(window, vault);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
}

test("WS-03 IN-01 IN-02 RES-08 PUB-01 PROJ-08 skill 从待办到层级和阅读页", async () => {
  await setup(async (page) => {
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await click("收集箱");
    await expect(page.locator(".inbox").getByRole("button", { name:"新建待办" })).toBeVisible();
    await expect(page.locator(".inbox .el-select")).toHaveCount(0);
    await click("新建待办");
    await click("新建 Skill");
    await click("确认并启用");
    const fill = (name: string, value: string) => page.getByRole("textbox", { name, exact: true }).fill(value);
    const { title, skill } = SKILL_SAMPLE;
    await fill("名称", title);
    await fill("归档目录", "工具/发布");
    await fill("适用场景", skill.scenario);
    await fill("需要提供", skill.inputs);
    await fill("预期结果", skill.result);
    await fill("步骤 1", skill.steps[0]!);
    await click("添加步骤");
    await fill("步骤 2", skill.steps[1]!);
    await fill("包内目录", "references");
    await fill("文件用途", "核对清单");
    await click("阅读预览");
    await expect(page.getByRole("status")).toContainText("已自动暂存");
    await expect(page.locator(".sb-skill-panel")).toContainText(skill.steps[1]!);
    await click("继续编辑");
    await expect(page.getByRole("textbox", { name: "文件用途" })).toHaveValue("核对清单");
    await fill("输出示例", skill.example);
    await page.locator('input[type="file"]').setInputFiles({ name: "说明.txt", mimeType: "text/plain", buffer: Buffer.from("附录") });
    await expect(page.getByText("references/说明.txt", { exact: true })).toBeVisible();
    await click("完成并归档");
    await expect(treeItem(page, title)).toBeVisible();
    const filter = page.getByLabel("按标题过滤");
    await filter.fill("不存在");
    await expect(treeItem(page, title)).toBeHidden();
    await filter.fill("发布");
    await expect(treeItem(page, title)).toBeVisible();
    await filter.clear();
    const detail = page.locator(".sb-skill");
    await expect(detail.locator("h1")).toHaveText(title);
    await expect(detail.locator(".sb-skill-tabs button")).toHaveText(["使用说明", "组成文件", "关联资源"]);
    await expect(detail.locator("h2")).toHaveText(["适用场景", "需要提供", "预期结果", "操作步骤", "输出示例"]);
    await expect(detail.locator("li")).toHaveText(skill.steps);
    const toggle = detail.getByRole("switch");
    await expect(toggle).toBeChecked();
    await toggle.press("Enter");
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeEnabled();
    await toggle.press("Space");
    await expect(toggle).toBeChecked();
    await click("组成文件");
    await expect(detail).toContainText("SKILL.md");
    await click("SKILL.md");
    await expect(detail.locator("ol li")).toHaveText(skill.steps);
    await click("原文");
    await expect(detail.locator("pre")).toContainText("description:");
    await click("预览");
    await expect(detail.locator("ol li")).toHaveText(skill.steps);
    await click("references/说明.txt");
    await expect(detail).toContainText("附录");
    await click("使用说明");
    await click("组成文件");
    await expect(detail.locator("pre")).toContainText("附录");
    await click("收集箱");
    await expect(page.locator("main")).toContainText("暂无待办");
  });
});

test("CAP-01 MEM-06 MEM-09 统一能力入口，未连接时引导接入，只有上传可导出记忆",async()=>{
  await setup(async page=>{
    const click=(name:string)=>page.getByRole("button",{name,exact:true}).first().click();
    await click("能力库");
    await expect(page.getByRole("heading",{name:"能力库",exact:true})).toBeVisible();
    await click("个人记忆");
    await expect(page.getByRole("button",{name:"接入 Hindsight",exact:true})).toBeVisible();
    await expect(page.getByText(/自动扫描|添加记忆|导出记忆/)).toHaveCount(0);
    await click("上传");
    const dialog=page.getByRole("dialog",{name:"选择上传内容"});
    await dialog.getByRole("button",{name:"个人记忆"}).click();
    await expect(page.getByRole("dialog",{name:"上传个人记忆"})).toContainText("hindsight.zip");
  });
});

test("RES-08 PROJ-08 PROJ-09 收录的自定义 Skill 读写保留文件头、正文和配套文件", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  const directory = mkdtempSync(path.join(tmpdir(),"skill-source-"));
  const skill = path.join(directory, ".agents/skills/check-env");
  mkdirSync(skill,{recursive:true});
  const source = "---\nname: check-env\ndescription: 核对部署\n---\n\n## 风险检查\n\n核实目标环境。\n";
  writeFileSync(path.join(skill,"SKILL.md"),source);
  writeFileSync(path.join(skill,"notes.txt"),"配套说明");
  const {app,window,errors}=await launch(data);
  try {
    await resizeWindow(app,window,1300,820);
    await app.evaluate(({dialog},folder)=>{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]});
    },directory);
    const click=(name:string)=>window.getByRole("button",{name,exact:true}).click();
    await click("接入本机项目");
    await click("选择目录");
    await window.getByRole("textbox",{name:"项目名称"}).fill("测试原件");
    await click("确认接入");
    await window.locator(".project-page").getByRole("button",{name:"存入 Skills",exact:true}).click({ timeout:5000 });
    const capture=window.getByRole("dialog",{name:"存入 Skills"});
    await expect(capture).toContainText("手动填写");
    await expect(capture.getByRole("button",{name:"确认存入"})).toBeDisabled();
    await capture.getByRole("textbox",{name:"中文名"}).fill("部署环境核对");
    await capture.getByRole("textbox",{name:"用途"}).fill("核对本次部署的目标环境。");
    await click("确认存入");
    await click("确认并启用");
    await expect(window.locator(".project-page")).toContainText("已收录");
    await expect(window.locator(".project-page")).toContainText("部署环境核对");
    await openOriginals(window,"Skills","check-env");
    const detail=window.locator(".sb-skill");
    await expect(detail).toContainText("核对部署");
    await expect(detail.getByRole("heading",{name:"风险检查"})).toBeVisible();
    await detail.getByRole("button",{name:"编辑",exact:true}).click();
    const input=detail.getByRole("textbox",{name:"SKILL.md",exact:true});
    await expect(input).toHaveValue(source);
    await expect(detail).toContainText("notes.txt");
    await input.fill("");
    await input.fill(source.replace("风险检查","核对事项"));
    await click("保存修改");
    await expect(detail.getByRole("heading",{name:"核对事项"})).toBeVisible();
    await click("组成文件");
    await click("notes.txt");
    await expect(detail.locator("pre")).toContainText("配套说明");
    expect(readFileSync(path.join(skill,"SKILL.md"),"utf8")).toBe(source);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    for (const dir of [vault,data,directory]) removeDir(dir);
  }
});

test("IN-01 IN-02 IN-03 RES-08 article 空稿、可视化、离开、归档、来源预览和丢弃", async () => {
  await setup(async (page, vault) => {
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await click("收集箱");
    await click("新建待办");
    await click("新建文章");
    await click("确认并启用");
    await click("首页");
    await click("收集箱");
    await expect(page.locator("main")).toContainText("暂无待办");
    await click("新建待办");
    await click("新建文章");
    const body = page.locator(".reader .ProseMirror").first();
    await body.click();
    await page.keyboard.insertText("未完成的笔记");
    await click("首页");
    await page.locator(".sb-home").getByText("未命名文章").click();
    await expect(body).toContainText("未完成的笔记");
    await body.click();
    await page.keyboard.press("Control+End");
    await body.evaluate((element, data) => {
      const transfer = new DataTransfer();
      const image = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      transfer.items.add(new File([image], "配图.png", { type: "image/png" }));
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
    }, readFileSync(path.join(vault, "docs", "示例 demo", "assets", "dot.png")).toString("base64"));
    const imageWidth = () => body.locator("img[src]").last().evaluate((image: HTMLImageElement) => image.naturalWidth);
    await expect.poll(imageWidth).toBe(1);
    await page.getByRole("textbox", { name: "标题", exact: true }).fill("暂存试验");
    await page.getByRole("combobox", { name: "归档目录" }).click();
    await page.getByRole("option", { name: "示例目录" }).click();
    await click("完成并归档");
    await expect(articleTitle(page)).toHaveText("暂存试验");
    await expect(body).toContainText("未完成的笔记");
    await expect.poll(imageWidth).toBe(1);
    await page.getByText("属性", { exact: true }).click();
    await click("从本文提炼 Skill");
    await click("存入收集箱");
    await expect(page.locator("main")).toContainText("暂存试验.md");
    await click("删除");
    await click("取消");
    await page.locator(".inbox .trash").first().click();
    await click("确认删除");
    await expect(page.locator("main")).toContainText("暂无待办");
  });
});

test("IN-01 关闭后重开保留最后一次输入", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  const session = await launch(data);
  try {
    const page = session.window;
    await resizeWindow(session.app, page, 1340, 850);
    await page.getByRole("button", { name: "收集箱" }).click();
    await page.getByRole("button", { name: "新建待办" }).click();
    await page.getByRole("button", { name: "新建 Skill" }).click();
    await page.getByRole("button", { name: "确认并启用" }).click();
    await page.getByRole("textbox", { name: "步骤 1" }).fill("关闭前的最后一次输入");
    const closed = page.waitForEvent("close");
    await page.evaluate(() => window.close());
    await closed;
    const reopened = await launch(data);
    try {
      await resizeWindow(reopened.app, reopened.window, 1340, 850);
      await reopened.window.getByRole("button", { name: "收集箱" }).click();
      await expect(reopened.window.getByRole("textbox", { name: "步骤 1" })).toHaveValue("关闭前的最后一次输入");
      expect(session.errors.concat(reopened.errors)).toEqual([]);
    } finally {
      await reopened.app.close();
    }
  } finally {
    if (!session.window.isClosed()) await session.app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("WS-02 RES-06 AI-01 关于独立编辑、命令进入设置、助手统一右抽屉", async () => {
  await setup(async (page, vault) => {
    const toolbar = page.locator(".toolbar");
    const button = (name: string) => page.getByRole("button", { name, exact:true });
    await expect(toolbar.getByRole("button", { name:/命令面板|新建/ })).toHaveCount(0);
    await expect(toolbar.getByRole("button").last()).toHaveAccessibleName("AI 助手");
    await expect(page.locator(".reader")).not.toContainText("测试首页的正文");
    await expect(page.locator(".inspector").getByRole("tab", { name:"AI 助手" })).toHaveCount(0);
    await button("AI 助手").click();
    await expect(page.locator(".el-drawer .assistant")).toBeVisible();
    await page.keyboard.press("Escape");
    await button("关于本站").click();
    await expect(page.locator(".sidebar-dock")).toHaveCount(0);
    await expect(page.locator(".reader")).toContainText("联系方式");
    await button("Markdown").click();
    const source = page.getByRole("textbox", { name:"关于本站 Markdown" });
    await source.fill("# 自由标题\n\n**测试正文**");
    await button("正文").click();
    await expect(page.locator(".reader h1")).toHaveText("自由标题");
    await button("知识库").click();
    await expect(page.locator(".reader")).toContainText("开头的段落");
    expect(readFileSync(path.join(vault,"docs/about/_index.md"),"utf8")).toContain("**测试正文**");
    await button("设置").click();
    await button("命令面板").click();
    await expect(page.getByRole("textbox",{name:"命令面板"})).toBeVisible();
  });
});

test("WS-03 IN-01 待办按时间分组，按正文与来源搜索，筛选后可恢复全部", async () => {
  await setup(async page => {
    const button = (name: string) => page.getByRole("button", { name, exact:true });
    await button("收集箱").click();
    await button("新建待办").click();
    await button("新建文章").click();
    await button("确认并启用").click();
    await page.getByRole("textbox", {name:"标题",exact:true}).fill("草稿 A");
    await page.locator(".draft .ProseMirror").fill("查找关键词");
    await expect(page.getByRole("status")).toContainText("已自动暂存");
    await expect(page.locator(".draft header [role=status]")).toHaveText("已自动暂存");
    const left = await page.locator(".draft .name input").evaluate(node => node.getBoundingClientRect().left);
    const bodyLeft = await page.locator(".draft .ProseMirror p").first().evaluate(node => node.getBoundingClientRect().left);
    expect(Math.abs(left - bodyLeft)).toBeLessThan(2);
    const list = page.locator(".inbox");
    await expect(list).toContainText("今天");
    const query = list.getByRole("textbox", {name:"搜索待办"});
    for (const text of ["关键词","手工新建"]) {
      await query.fill(text);
      await expect(list).toContainText("草稿 A");
    }
    await query.fill("没有的内容");
    await expect(list).not.toContainText("草稿 A");
    await expect(page.locator("main")).toContainText("没有匹配的待办");
    await button("查看全部待办").click();
    await button("按类型筛选").click();
    await page.getByRole("menuitem", {name:/Skill/}).click();
    await expect(list).not.toContainText("草稿 A");
    await button("查看全部待办").click();
    await expect(page.locator(".draft .ProseMirror")).toContainText("查找关键词");
  });
});

test("RES-06 RES-07 旧收藏按用途分流，普通链接仍可阅读", async () => {
  await setup(async (page, vault) => {
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const original = "---\ntitle: 开源项目收藏\nspecial: true\n---\n\n## 工具库\n- [画图入口](https://github.com/plait-board/drawnix)\n## 开发\n- [项目](https://github.com/example/demo)\n- [阅读资料](https://example.org/read)\n";
    const legacy = path.join(vault, "docs/开源项目收藏/_index.md");
    mkdirSync(path.dirname(legacy), { recursive: true });
    writeFileSync(legacy, original);
    await button("收集箱").click();
    await button("新建待办").click();
    await button("新建文章").click();
    await button("确认并启用").click();
    await button("开源收藏").click();
    await expect(page.locator("main")).toContainText("待补全");
    await expect(page.locator("main")).not.toContainText("画图入口");
    await expect(page.locator(".sb-bookmark")).toHaveCount(2);
    await page.locator(".sb-bookmark").filter({hasText:"阅读资料"}).click();
    await expect(page.getByRole("textbox", {name:"原链接"})).toHaveValue("https://example.org/read");
    await button("工具库").click();
    await page.locator(".sb-bookmark").filter({hasText:"Drawnix"}).click();
    await expect(page.getByRole("textbox", {name:"网址"})).toHaveValue("https://drawnix.com/");
    await expect(page.locator("main")).toContainText("plait-board/drawnix");
    await expect(page.locator("main")).toContainText("添加主题");
    await expect(page.locator("main")).toContainText("导出的图片");
    await expect(button("组成文件")).toHaveCount(0);
    expect(readFileSync(legacy, "utf8")).toBe(original);
  });
});

test("RES-06 空文库不回原首页，首次写关于按需创建且不预填正文", async () => {
  const vault = mkdtempSync(path.join(tmpdir(), "sololog-e2e-empty-"));
  mkdirSync(path.join(vault, "docs"));
  writeFileSync(path.join(vault, "_index.md"), "这里是原首页");
  const data = makeDataDir(vault);
  const {app, window:page, errors} = await launch(data);
  try {
    const main = page.locator("main");
    await expect(main).toContainText("暂无文章");
    await page.getByRole("button", {name:"关于本站"}).click();
    await main.getByRole("button", {name:"开始写作"}).click();
    await main.getByRole("button", {name:"Markdown"}).click();
    const source = main.getByRole("textbox", {name:"关于本站 Markdown"});
    await expect(source).toHaveValue("");
    await source.fill("## 自由写作");
    await page.getByRole("button", {name:"知识库",exact:true}).click();
    await expect(main).toContainText("暂无文章");
    expect(readFileSync(path.join(vault,"docs/about/_index.md"),"utf8")).toContain("## 自由写作");
    expect(readFileSync(path.join(vault,"_index.md"),"utf8")).toBe("这里是原首页");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});
