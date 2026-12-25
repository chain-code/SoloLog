import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir } from "./launch.ts";
import { resizeWindow } from "./ui.ts";

test("A-2 U-5 助手关闭按钮避开标题栏，点击仅关闭助手", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  const {app,window:page,errors}=await launch(data);
  try {
    for (const width of [1320,840]) {
      await resizeWindow(app,page,width,820);
      await page.getByRole("button",{name:"AI 助手",exact:true}).click();
      const drawer = page.locator(".assistant-drawer");
      const close = drawer.locator(".el-drawer__close-btn");
      await expect(close).toBeVisible();
      const height = await page.locator(".toolbar").first().evaluate(el=>el.getBoundingClientRect().bottom);
      expect((await close.boundingBox())!.y).toBeGreaterThanOrEqual(height);
      await close.click();
      await expect(drawer).toBeHidden();
      expect(page.isClosed()).toBe(false);
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});
