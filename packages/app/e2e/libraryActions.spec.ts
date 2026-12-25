import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { launch, makeDataDir, makeFixtureVault, removeDir, writeVaultFile } from "./launch.ts";
import { openOriginals, resizeWindow } from "./ui.ts";

test("WS-06 WS-07 RES-09 六库刷新、拖动收藏与撤销，右键移动", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  mkdirSync(vault + "/docs/开源项目收藏",{recursive:true});
  writeVaultFile(vault,"docs/开源项目收藏/_index.md","---\ntitle: 开源项目收藏\nspecial: true\n---\n## 阅读\n- [阅读资料](https://example.org/one)\n## 教程\n- [学习教程](https://example.org/two)\n");
  const { app, window:page, errors } = await launch(data);
  try {
    await resizeWindow(app,page,1400,900);
    const button = (name:string) => page.getByRole("button",{name,exact:true});
    for (const label of ["知识库","Skills","Agents","工作流","工具库","开源收藏"]) {
      if(["Skills","Agents","工作流"].includes(label)) await openOriginals(page,label);
      else await button(label).click();
      await expect(button("刷新"+(label==="开源收藏"?"收藏":label))).toBeVisible();
    }
    await button("收集箱").click();
    await button("新建待办").click();
    await button("新建文章").click();
    await button("确认并启用").click();
    await button("开源收藏").click();
    const card = page.locator("main .sb-bookmark").filter({hasText:"阅读资料"});
    const destination = page.locator('[data-folder="教程"]');
    await expect(destination.locator("small")).toHaveText("1");
    await expect(card).toContainText("阅读");
    await card.dragTo(destination);
    await expect(button("撤销移动")).toBeVisible();
    await expect(destination.locator("small")).toHaveText("2");
    await expect(card).toContainText("教程");
    await button("撤销移动").click();
    await expect(card).not.toContainText("教程");
    await card.click({button:"right"});
    await button("移动到…").click();
    await page.getByRole("dialog").getByText("教程",{exact:true}).click();
    await button("移动").click();
    await expect(card).toContainText("教程");
    await expect(page.locator(".sb-bookmark")).toHaveCount(2);
    const sort = page.locator(".sb-gallery .el-select");
    await sort.click();
    await page.getByRole("option",{name:"名称排序",exact:true}).click();
    await card.click();
    await button("返回全部收藏").click();
    await expect(sort).toContainText("名称排序");
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("RES-07 LINK-01 卡片离开时不读取屏外关联，滚到关联区再解析入链", async () => {
  const vault = makeFixtureVault();
  const data = makeDataDir(vault);
  mkdirSync(vault+"/.solobase");
  mkdirSync(vault+"/bookmarks");
  writeVaultFile(vault,".solobase/format.json",JSON.stringify({version:1,sourceId:randomUUID()}));
  for (const title of ["教程一","教程二"]) {
    const id = randomUUID();
    const bookmark = {title,kind:"link",name:"example.org",url:"https://example.org/"+id,
      description:"本节有详细说明。\n".repeat(25),repoId:null,stars:0,forks:0,language:"",license:"",pushedAt:"",fetchedAt:"",note:""};
    writeVaultFile(vault,"bookmarks/"+id+".json",JSON.stringify({folder:"教程",private:false,bookmark}));
  }
  writeVaultFile(vault,"docs/示例 demo/other.md","---\ntitle: 引用示例\n---\n[链接](/bookmarks/教程/教程二/)");
  const {app,window:page,errors} = await launch(data);
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  try {
    await resizeWindow(app,page,1200,680);
    await button("开源收藏").click();
    const cards = page.locator(".sb-bookmark");
    await expect(cards).toHaveCount(2);
    const requests = await app.evaluateHandle(({ipcMain}) => {
      const calls:string[] = [];
      ipcMain.on("electron-trpc",(_,msg) => {
        if (msg.operation?.path === "library.links") calls.push(msg.operation.path);
      });
      return calls;
    });
    const relations = page.locator(".sb-card-detail .relations");
    for (const title of ["教程一","教程二"]) {
      await cards.filter({hasText:title}).click();
      await expect(page.getByRole("textbox",{name:"名称",exact:true})).toHaveValue(title);
      await expect(relations).toBeAttached();
      await expect(relations).not.toBeInViewport();
      if (title === "教程一") await button("返回全部收藏").click();
    }
    expect(await requests.jsonValue()).toEqual([]);
    await relations.scrollIntoViewIfNeeded();
    await expect(relations).toContainText("引用示例");
    await expect(relations).toContainText("被正文引用");
    expect(await requests.jsonValue()).toEqual(["library.links"]);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("RES-07 WS-06 只补仓库缺失项，重试不触碰已成功的零 Star 仓库", async () => {
  const requests:string[]=[];
  const server=createServer((request,response) => {
    const name=request.url!.replace("/repos/","");
    requests.push(name);
    if (name==="demo/two" && requests.filter(x=>x===name).length===1) {
      response.writeHead(429).end();
      return;
    }
    response.setHeader("Content-Type","application/json");
    response.end(JSON.stringify({id:name==="demo/one"?10:20,full_name:name,description:"remote description",private:false,stargazers_count:0,forks_count:0}));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if (!address || typeof address==="string") throw new Error("未启动测试服务器");
  const vault=makeFixtureVault();
  mkdirSync(vault+"/docs/开源项目收藏",{recursive:true});
  writeVaultFile(vault,"docs/开源项目收藏/_index.md",[
    "---","title: 开源项目收藏","special: true","---","## 研发",
    "- [保留一](https://github.com/demo/one)","- [保留二](https://github.com/demo/two)","- [普通网址](http://127.0.0.1/book)",
  ].join("\n"));
  const data=makeDataDir(vault);
  const {app,window:page,errors}=await launch(data,{SOLOLOG_GITHUB_ENDPOINT:"http://127.0.0.1:"+address.port});
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  try {
    await resizeWindow(app,page,1400,900);
    await button("收集箱").click();
    await button("新建待办").click();
    await button("新建文章").click();
    await button("确认并启用").click();
    await button("开源收藏").click();
    const cards=page.locator(".sb-bookmark");
    await expect(cards).toHaveCount(3);
    await button("刷新范围").click();
    await page.getByText("只补缺失的仓库数据 · 2",{exact:true}).click();
    await expect(button("重试失败项")).toBeVisible();
    await button("重试失败项").click();
    await expect(page.locator("main")).toContainText("刷新完成，成功 1 项");
    expect(requests.sort()).toEqual(["demo/one","demo/two","demo/two"]);
    await expect(page.locator("main")).toContainText("保留一");
    await expect(page.locator("main")).not.toContainText("remote description");
    await button("刷新范围").click();
    await expect(page.getByText("只补缺失的仓库数据 · 0",{exact:true})).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    server.close();
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});

test("K-3 IN-01 RES-01 RES-07 暂存及卡片单项编辑不触发无关重读", async () => {
  const vault = makeFixtureVault();
  mkdirSync(vault+"/docs/开源项目收藏",{recursive:true});
  writeVaultFile(vault,"docs/开源项目收藏/_index.md",[
    "---","title: 开源项目收藏","special: true","---","## 读物",
    "- [参考](https://example.org/read)","## 工具库","- [作图](https://example.org/draw)",
  ].join("\n"));
  const data = makeDataDir(vault);
  const { app,window:page,errors } = await launch(data);
  const button = (name:string) => page.getByRole("button",{name,exact:true});
  const input = (name:string) => page.getByRole("textbox",{ name,exact:true });
  try {
    await button("收集箱").click();
    await button("新建待办").click();
    await button("新建文章").click();
    await button("确认并启用").click();
    await expect(input("标题")).toBeVisible();
    const calls = await app.evaluateHandle(({ipcMain}) => {
      const paths:string[] = [];
      ipcMain.on("electron-trpc",(_,msg) => {
        if (/^(library|workspace)\./.test(msg.operation?.path)) paths.push(msg.operation.path);
      });
      return paths;
    });
    const settled = async () => {
      // 含监听合批和关联区进入视口的等待时间。
      await page.waitForTimeout(1100);
      return calls.evaluate(paths => paths.splice(0));
    };
    await settled();
    await input("标题").fill("只存待办");
    await expect(page.getByText("已自动暂存",{exact:true}).first()).toBeVisible();
    expect.soft(await settled()).toEqual(["workspace.save"]);
    for (const [section,field] of [["开源收藏","个人备注"],["工具库","用途"]]) {
      await button(section).click();
      await page.locator(".sb-bookmark").first().click();
      await expect(input(field)).toBeVisible();
      await settled();
      await input(field).fill("仅修改"+field);
      await expect(page.locator(".sb-card-detail [role=status]")).toHaveText("已自动保存");
      expect.soft(await settled()).toEqual(["library.update"]);
      if (section === "开源收藏") {
        await input("原链接").fill("无效链接");
        await expect(button("重试")).toBeVisible();
        await expect(input("原链接")).toHaveValue("无效链接");
        await expect(input(field)).toHaveValue("仅修改个人备注");
        await button("重试").click();
        await expect(page.locator(".sb-card-detail [role=status]")).toHaveText("未保存");
        await input("原链接").fill("https://example.org/updated");
        await expect(page.locator(".sb-card-detail [role=status]")).toHaveText("已自动保存");
        await expect(input("原链接")).toHaveValue("https://example.org/updated");
      } else {
        // 开关进入忙碌态时第一笔请求已发出。在回执前继续输入，第二笔必须使用新版本。
        await input(field).evaluate(text => {
          const toggle = document.querySelector<HTMLInputElement>(".sb-card-detail .visibility input")!;
          const observer = new MutationObserver(() => {
            if (!toggle.disabled) return;
            observer.disconnect();
            (text as HTMLTextAreaElement).value = "仅修改用途并继续输入";
            text.dispatchEvent(new Event("input",{bubbles:true}));
          });
          observer.observe(toggle,{attributes:true,attributeFilter:["disabled"]});
        });
        await input(field).fill("仅修改用途中");
        await expect(input(field)).toHaveValue("仅修改用途并继续输入");
        await expect(page.locator(".sb-card-detail [role=status]")).toHaveText("已自动保存");
        expect(await settled()).toEqual(["library.update","library.update"]);
      }
      await button(section === "工具库" ? "返回全部工具" : "返回全部收藏").click();
      if (field === "用途") await expect(page.locator(".sb-bookmark").first()).toContainText("仅修改用途并继续输入");
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    removeDir(data);
    removeDir(vault);
  }
});
