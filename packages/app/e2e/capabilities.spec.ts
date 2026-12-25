import { test,expect } from "@playwright/test";
import { launch,makeDataDir,makeFixtureVault,removeDir } from "./launch.ts";
import { resizeWindow } from "./ui.ts";

test("CAP-01 目录直接管理原件，版本和可见性限定在资源详情",async()=>{
  const vault=makeFixtureVault();
  const data=makeDataDir(vault);
  const {app,window:page,errors}=await launch(data);
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  try{
    await resizeWindow(app,page,1403,822);
    await button("能力库").click();
    await expect(page.getByRole("heading",{name:"全部资源"})).toBeVisible();
    await expect(button("版本历史")).toHaveCount(0);
    await button("在「Skills」中新建").click();
    const input=page.getByRole("textbox",{name:"名称",exact:true});
    await input.fill("ssh-server-access");
    await input.press("Enter");
    await button("确认并启用").click();
    const pageArea=page.locator(".ability-page");
    await expect(pageArea.getByRole("button",{name:"版本历史"})).toBeVisible();
    const toggle=pageArea.getByRole("switch");
    await expect(toggle).toBeChecked();
    await pageArea.locator(".el-switch__core").click();
    await expect(toggle).not.toBeChecked();
    await button("查看公开范围").click();
    await expect(page.getByRole("dialog")).toContainText("ssh-server-access");
    await page.keyboard.press("Escape");
    await button("返回能力库").click();
    await expect(page.locator(".ability-card")).toContainText("公开");
    await expect(button("版本历史")).toHaveCount(0);
    await expect(page.getByText(/已提炼的能力|本项目任务|提炼为能力/)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {await app.close();removeDir(data);removeDir(vault);}
});
