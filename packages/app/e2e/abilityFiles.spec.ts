import { test,expect } from "@playwright/test";
import { makeFakeAiTool } from "./fakeAi.ts";
import { launch,makeDataDir,makeFixtureVault,removeDir } from "./launch.ts";
import { choose, resizeWindow, treeItem } from "./ui.ts";

test("CAP-01 abilities 卡片、直接编辑、仅在改名弹窗生成、搜索与原件保持一致",async()=>{
  const vault=makeFixtureVault();
  const data=makeDataDir(vault,{ai:{tool:"claude"}});
  const ai=makeFakeAiTool();
  ai.script({match:"api-diff",silentMs:1000,text:JSON.stringify({title:"接口变更对比",description:"标出不兼容的字段变更。"})});
  const {app,window:page,errors}=await launch(data,ai.env);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const field=(name:string)=>page.getByRole("textbox",{name,exact:true});
  const generate=button("AI 生成中文名和用途");
  try{
    await resizeWindow(app,page,1440,900);
    await button("能力库").click();
    await expect(page.getByRole("heading",{name:"全部资源"})).toBeVisible({timeout:5000});
    await expect(page.getByText(/按任务使用|原件管理|AI 重新生成/)).toHaveCount(0);
    await page.locator(".gallery").getByRole("button",{name:"新建",exact:true}).click();
    await page.getByText("新建 Skill",{exact:true}).click();
    await field("名称").fill("api-diff");
    await field("用途").fill("Compare API versions");
    await expect(generate).toHaveCount(0);
    await button("创建").click();
    await button("确认并启用").click();
    const editor=page.locator(".ability-page .ProseMirror");
    await expect(editor).toHaveAttribute("contenteditable","true");
    await expect(button("原文")).toHaveCount(0);
    await expect(button("正文")).toHaveCount(0);
    await expect(generate).toHaveCount(0);
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("Compare schemas before release");
    await button("修改中文名和用途").click();
    await expect(field("中文名")).toHaveValue("api-diff");
    expect(ai.calls()).toHaveLength(0);
    await generate.click();
    await expect(button("正在生成…")).toBeDisabled();
    await expect(field("中文名")).toBeDisabled();
    await expect(field("用途")).toBeDisabled();
    await expect(page.getByRole("dialog").getByRole("button",{name:"保存",exact:true})).toBeDisabled();
    await expect(field("中文名")).toHaveValue("接口变更对比",{timeout:10000});
    await expect(field("用途")).toHaveValue("标出不兼容的字段变更。");
    expect(ai.calls()[0]?.prompt).toContain("Compare schemas before release");
    await button("还原").click();
    await expect(field("用途")).toHaveValue("Compare API versions");
    await field("中文名").fill("接口变更对比");
    await field("用途").fill("识别不兼容的字段。");
    await page.getByRole("dialog").getByRole("button",{name:"保存",exact:true}).click();
    await expect(editor).toContainText("Compare schemas before release");
    await expect(treeItem(page,"接口变更对比").first()).toBeVisible();
    await button("返回能力库").click();
    await field("搜索名称或用途").fill("不兼容");
    const card=page.locator(".ability-card").filter({hasText:"api-diff"});
    await expect(card).toContainText("识别不兼容的字段。");
    await expect(generate).toHaveCount(0);
    await card.click();
    await expect(editor).toContainText("Compare schemas before release");
    await button("返回能力库").click();
    await expect(field("搜索名称或用途")).toHaveValue("不兼容");
    await choose(app,card,"修改中文名和用途");
    await field("中文名").fill("取消修改");
    await generate.click();
    await expect(button("正在生成…")).toBeVisible();
    await button("取消").click();
    await expect(card).toContainText("接口变更对比");
    await expect.poll(()=>ai.calls().length).toBe(2);
    await choose(app,card,"修改中文名和用途");
    await expect(field("用途")).toHaveValue("识别不兼容的字段。");
    await button("取消").click();
    expect(errors).toEqual([]);
  }finally{await app.close();removeDir(vault);removeDir(data);removeDir(ai.dir);}
});

test("CAP-01 能力库共用知识库目录，名称创建、直接编辑、JSON 草稿与回读",async()=>{
  const vault=makeFixtureVault();
  const data=makeDataDir(vault);
  const {app,window:page,errors}=await launch(data);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const tree=page.locator(".sidebar-dock .content-tree");
  const name=page.getByRole("textbox",{name:"名称",exact:true});
  const source=page.getByRole("textbox",{name:"文件原文"});
  const editor=page.locator(".ability-page .ProseMirror");
  const add=async (target:string,title:string)=>{
    await button("在「"+target+"」中新建").click({timeout:5000});
    await name.fill(title);
    await name.press("Enter");
  };
  try{
    await resizeWindow(app,page,1360,840);
    await button("能力库").click();
    await expect(tree).toContainText("Skills",{timeout:5000});
    await expect(page.locator(".inspector-dock")).toHaveCount(0);
    await expect(button("按任务找")).toHaveCount(0);
    await add("Skills","版本检查");
    await button("确认并启用").click();
    await expect(tree).toContainText("SKILL.md");
    await expect(button("原文")).toHaveCount(0);
    await editor.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("检查版本号");
    await add("版本检查","settings.json");
    await expect(source).toHaveText("{}");
    await expect(page.locator(".cm-lineNumbers")).toBeVisible();
    await source.fill("{");
    await expect(page.getByText(/JSON 格式有误/)).toBeVisible();
    await tree.getByText("SKILL.md",{exact:true}).click();
    await expect(editor).toContainText("检查版本号");
    await add("版本检查","说明.md");
    await tree.getByText("settings.json").click();
    await expect(source).toHaveText("{");
    await source.fill('{"valid":true,"id":9007199254740993}');
    await button("格式化").click();
    await expect(source).toContainText(/"valid": true.*9007199254740993/s);
    await add("Agents","review");
    await expect(tree).toContainText("review.toml");
    await add("工作流","review-check");
    await expect(source).toContainText(/"dsl": "1.1.0"/);
    await tree.getByText("settings.json").click();
    await expect(source).toContainText(/"valid": true.*9007199254740993/s);
    await page.getByRole("tab",{name:"搜索"}).click();
    await page.getByRole("textbox",{name:"搜索能力库"}).fill("检查版本号");
    await button("版本检查 / SKILL.md").click();
    await expect(editor).toContainText("检查版本号");
    const leaf=(name:string)=>treeItem(page,name).first();
    await choose(app,leaf("版本检查"),"新建子目录…");
    await name.fill("参考");
    await name.press("Enter");
    await expect(leaf("参考")).toBeVisible();
    await leaf("settings.json").dragTo(leaf("参考"));
    await expect(leaf("参考").locator('xpath=ancestor::*[@role="treeitem"][1]')).toContainText("settings.json");
    await choose(app,leaf("settings.json"),"删除…");
    await page.locator(".el-message-box:visible .el-button--primary").click();
    await expect(leaf("settings.json")).toHaveCount(0);
    await button("撤销").click();
    await expect(leaf("settings.json")).toBeVisible();
    await leaf("settings.json").click();
    await expect(source).toContainText("9007199254740993");
    await leaf("版本检查").click();
    await leaf("workflow.json").click();
    await leaf("版本检查").click();
    await expect(editor).toContainText("检查版本号");
    await choose(app,leaf("Skills"),"新建子目录…");
    await name.fill("研发");
    await name.press("Enter");
    await expect(leaf("研发")).toBeVisible();
    await leaf("版本检查").dragTo(leaf("研发"));
    await expect(leaf("研发").locator('xpath=ancestor::*[@role="treeitem"][1]')).toContainText("版本检查");
    await leaf("研发").click();
    await expect(page.locator(".ability-card")).toHaveCount(1);
    await page.locator(".ability-card").dragTo(leaf("Skills"));
    await expect(page.locator(".ability-card")).toHaveCount(0);
    await button("撤销").click();
    await expect(page.locator(".ability-card")).toHaveCount(1);
    await button("全部资源").click();
    await expect(page.locator(".ability-card")).toHaveCount(3);
    expect(errors).toEqual([]);
  } finally{
    await app.close();
    removeDir(data); removeDir(vault);
  }
});

test("CAP-01 文件树排序撤销、Agent 入口与任务入口移除",async()=>{
  const vault=makeFixtureVault();
  const data=makeDataDir(vault);
  const {app,window:page,errors}=await launch(data);
  const button=(name:string)=>page.getByRole("button",{name,exact:true}).first();
  const fill=(name:string,text:string)=>page.getByRole("textbox",{name,exact:true}).fill(text);
  const leaf=(name:string)=>treeItem(page,name).first();
  async function add(title:string){
    await button("在「Skills」中新建").click();
    const field=page.getByRole("textbox",{name:"名称",exact:true});
    await field.fill(title);
    await field.press("Enter");
  }
  try{
    await resizeWindow(app,page,1360,840);
    await button("能力库").click();
    await expect(button("按任务使用")).toHaveCount(0);
    await add("交付检查");
    await button("确认并启用").click();
    await expect(page.getByRole("dialog",{name:/新建/})).toHaveCount(0);
    await expect(page.locator(".ability-page header h1")).toHaveText("交付检查");
    await add("核对脚本");
    await button("首页").click();
    await button("能力库").click();
    await expect(page.locator(".abilities .tasks")).toHaveCount(0);
    await expect(page.locator(".ability-card")).toHaveCount(2);
    await expect(page.getByText("暂无用途说明")).toHaveCount(2);
    const firstCard=page.locator(".ability-card").first();
    const firstTitle=await firstCard.locator(".name").innerText();
    await firstCard.dragTo(leaf(firstTitle==="交付检查"?"核对脚本":"交付检查"));
    await expect(firstCard.locator(".name")).not.toHaveText(firstTitle);
    await button("撤销").click();
    await expect(firstCard.locator(".name")).toHaveText(firstTitle);
    await expect(leaf("交付检查")).toBeVisible();
    await button("在「Agents」中新建").click();
    await fill("名称","reviewer");
    await page.getByRole("textbox",{name:"名称",exact:true}).press("Enter");
    await leaf("reviewer.toml").click();
    await expect(page.getByRole("textbox",{name:"文件原文"})).toHaveValue(/developer_instructions/);
    expect(errors).toEqual([]);
  }finally{
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("CAP-01 关闭窗口前保存最后一次修改",async()=>{
  const vault=makeFixtureVault();
  const data=makeDataDir(vault);
  const session=await launch(data);
  const page=session.window;
  try{
    await resizeWindow(session.app,page,1340,850);
    await page.getByRole("button",{name:"能力库",exact:true}).click();
    await page.getByRole("button",{name:"在「Skills」中新建"}).click();
    const field=page.getByRole("textbox",{name:"名称",exact:true});
    await field.fill("保存检查");
    await field.press("Enter");
    await page.getByRole("button",{name:"确认并启用"}).click();
    await page.locator(".ability-page .ProseMirror").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText("关闭前的修改");
    const closed=page.waitForEvent("close");
    await page.evaluate(()=>window.close());
    await closed;
    const next=await launch(data);
    try{
      await resizeWindow(next.app,next.window,1340,850);
      await next.window.getByRole("button",{name:"能力库",exact:true}).click();
      await next.window.locator(".ability-card").filter({hasText:"保存检查"}).click();
      await expect(next.window.locator(".ability-page .ProseMirror")).toContainText("关闭前的修改");
      expect([...session.errors,...next.errors]).toEqual([]);
    }finally{await next.app.close();}
  }finally{
    if(!page.isClosed())await session.app.close();
    removeDir(data);
    removeDir(vault);
  }
});
