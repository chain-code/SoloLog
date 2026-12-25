import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir } from "./launch.ts";
import { choose, resizeWindow, treeItem } from "./ui.ts";

test("WS-07 RES-09 shell lifecycle 目录右键创建、改名、移动、删除和默认保留", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  const {app, window:page, errors} = await launch(data);
  const button=(name:string) => page.getByRole("button",{name,exact:true});
  const folder=(name:string) => page.locator('[data-folder="'+name+'"]');
  const input=(name:string) => page.getByRole("textbox",{name,exact:true});
  const menu=(path:string,label:string) => choose(app,folder(path),label);
  try {
    await resizeWindow(app,page,1400,900);
    await button("工具库").click();
    await button("新建到指定目录").click();
    await button("新建工具").click();
    await button("确认并启用").click();
    await input("名称").fill("格式检查");
    await input("用途").fill("检查文本格式");
    await input("网址").fill("https://example.org/");
    await input("归档目录").fill("开发/核对");
    await button("完成并归档").click();
    await menu("开发/核对","重命名…");
    const prompt=page.locator(".el-message-box:visible");
    await expect(prompt.getByRole("textbox")).toHaveValue("核对");
    await prompt.getByRole("textbox").fill("检查");
    await button("确定").click();
    await expect(folder("开发/检查")).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await menu("开发","新建子目录…");
    await expect(prompt).toContainText("在「开发」下新建子目录");
    await prompt.getByRole("textbox").fill("工具");
    await button("确定").click();
    await expect(folder("开发/工具")).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await menu("开发/检查","移动到…");
    const dialog=page.getByRole("dialog");
    await dialog.getByText("工具",{exact:true}).click();
    await dialog.getByRole("button",{name:"移动",exact:true}).click();
    await expect(folder("开发/工具/检查")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await treeItem(page,"格式检查").click();
    await expect(input("名称")).toHaveValue("格式检查");
    await menu("开发/工具","删除…");
    await expect(dialog).toContainText("1 项资源");
    await expect(dialog).toContainText("1 个子目录");
    await expect(dialog.getByRole("radio",{name:"保留资源并移至上级"})).toBeChecked();
    await dialog.getByRole("button",{name:"取消"}).click();
    await expect(folder("开发/工具/检查")).toBeVisible();
    await expect(dialog).toHaveCount(0);
    await menu("开发/工具","删除…");
    await dialog.getByRole("button",{name:"确认删除"}).click();
    await expect(folder("开发/检查")).toBeVisible();
    await expect(input("名称")).toHaveValue("格式检查");
    await menu("开发/检查","删除…");
    await dialog.getByText("连同内容一起删除",{exact:true}).click();
    await dialog.getByRole("button",{name:"确认删除"}).click();
    await expect(folder("开发/检查")).toHaveCount(0);
    await expect(page.locator(".sb-bookmark")).toHaveCount(0);
    await expect(input("名称")).toHaveCount(0);
    await menu("开发","删除…");
    await expect(prompt).toContainText("删除空目录");
    await prompt.getByRole("button",{name:"删除",exact:true}).click();
    await expect(folder("开发")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("L-11 WS-07 知识库有直属文章的一级目录保留默认安全选项，取消不改文章", async () => {
  const vault=makeFixtureVault();
  const data=makeDataDir(vault);
  const {app,window:page,errors}=await launch(data);
  try {
    await resizeWindow(app,page,1400,900);
    await page.getByRole("button",{name:"知识库",exact:true}).click();
    await choose(app,treeItem(page,"示例目录"),"删除…");
    const dialog=page.getByRole("dialog",{name:"删除目录"});
    await expect(dialog).toContainText("3 篇文章");
    await expect(dialog.getByRole("button",{name:"取消"})).toBeFocused();
    await expect(dialog).toContainText("目录页");
    await expect(dialog.getByRole("radio",{name:"保留资源并移至上级"})).toBeChecked();
    const confirm=dialog.getByRole("button",{name:"确认删除"});
    await expect(confirm).toBeDisabled();
    expect(await confirm.evaluate(element => {
      const style=getComputedStyle(element);
      return style.color!==style.backgroundColor;
    })).toBe(true);
    await dialog.getByText("连同内容一起删除",{exact:true}).click();
    await expect(confirm).toBeEnabled();
    await dialog.getByRole("button",{name:"取消"}).click();
    await expect(treeItem(page,"示例目录")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});
