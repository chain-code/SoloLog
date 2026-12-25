import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import path from "node:path";
import { launch,makeDataDir,makeFixtureVault,removeDir } from "./launch.ts";
import { openSettings,resizeWindow } from "./ui.ts";
import { git, makeRepo } from "./git.ts";

function dockerShim(dir:string,fake:string){
  if(process.platform==="win32"){
    writeFileSync(path.join(dir,"docker.cmd"),`@"${process.execPath}" "${fake}" %*\r\n`);
  }else{
    writeFileSync(path.join(dir,"docker"),`#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`,{mode:0o700});
  }
}

function mockHost(dir:string,id:string,api:number){
  const port=(value:number)=>[{HostIp:"127.0.0.1",HostPort:String(value)}];
  const host={Id:id,Name:"/hindsight-test",Config:{Image:"images.hindsight.ai/hindsight:1.4.1"},State:{Running:true},
    Mounts:[{Type:"volume",Name:"test-data",Destination:"/home/hindsight/.pg0"}],
    HostConfig:{RestartPolicy:{Name:"no"},PortBindings:{"8888/tcp":port(api),"9999/tcp":port(9999)}}};
  mkdirSync(path.join(dir,"hindsight"));
  writeFileSync(path.join(dir,"hindsight/binding.json"),JSON.stringify({instance:id}));
  writeFileSync(path.join(dir,"host.json"),JSON.stringify(host));
}

test("MEM-08 引导部署锁定表单，重开设置显示阶段，失败保留参数可重试",async()=>{
  const vault=makeFixtureVault();
  const dir=makeDataDir(vault);
  const fake=path.join(dir,"docker.cjs");
  writeFileSync(fake,`
    const fs=require("node:fs");
    if(process.argv[2]==="context")console.log("unix:///tmp/mock");
    if(process.argv[4]==="run"){
      fs.appendFileSync(__dirname+"/calls","1");
      const timer=setInterval(()=>{if(fs.existsSync(__dirname+"/release"))process.exit(1)},50);
      setTimeout(()=>process.exit(1),15000);
    }
  `);
  dockerShim(dir,fake);
  const {app,window:page,errors}=await launch(dir,{PATH:dir+path.delimiter+process.env.PATH});
  const settings=async()=>{
    const dialog=await openSettings(page);
    await dialog.getByRole("menuitem",{name:"个人记忆"}).click();
  };
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const name=page.getByRole("textbox",{name:"容器名"});
  const deploy=button("部署并启动");
  const loading=button("部署中…");
  try{
    await resizeWindow(app,page,1360,860);
    await settings();
    await button("引导部署").click();
    await button("使用空闲端口").click();
    await name.fill("local-demo");
    await expect(deploy).toBeEnabled();
    const position=await deploy.boundingBox();
    await deploy.click();
    await expect(loading).toBeDisabled();
    await expect(name).toBeDisabled();
    await expect(page.getByRole("spinbutton",{name:"API 端口"})).toBeDisabled();
    await expect(page.getByText(/正在部署 Hindsight，关闭设置后仍会继续/)).toBeVisible();
    expect(await loading.boundingBox()).toEqual(position);
    await button("关闭设置").click();
    await expect(loading).toBeHidden();
    await settings();
    await expect(loading).toBeDisabled();
    await expect(name).toHaveValue("local-demo");
    writeFileSync(path.join(dir,"release"),"");
    await expect(page.locator(".management").getByRole("alert")).toContainText("Docker 操作失败");
    await expect(deploy).toBeEnabled();
    await expect(name).toHaveValue("local-demo");
    await deploy.click();
    await expect.poll(()=>readFileSync(path.join(dir,"calls"),"utf8")).toBe("11");
    await expect(deploy).toBeEnabled();
    expect(errors).toEqual([]);
  }finally{
    writeFileSync(path.join(dir,"release"),"");
    await app.close();
    removeDir(vault);removeDir(dir);
  }
});

test("MEM-06 MEM-07 MEM-08 实例就绪，直接编辑与冲突核对，来源跳转和管理",async()=>{
  const vault=makeFixtureVault();
  const dir=makeDataDir(vault);
  const id="a".repeat(64);
  let text="交付前先验证安装包";
  let changes=0;
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url!,"http://localhost");
    const type=url.searchParams.get("type");
    if(req.method==="PATCH"){
      let body="";
      for await (const chunk of req) body+=chunk;
      text=JSON.parse(body).text;
      changes++;
    }
    const fact={id:"fact",text,type:"world",state:"valid",metadata:{source:"codex"},date:"2026-12-23T08:10:00Z"};
    const derived={id:"summary",text:"发布习惯",type:"observation",source_memories:[fact]};
    const items=[fact,derived].filter(item=>!type || item.type===type);
    const data=url.pathname.endsWith("/banks")?{banks:[{bank_id:"personal",name:"个人通用"}],total:1}
      :url.pathname.endsWith("/list")?{items,total:items.length}:url.pathname.endsWith("summary")?derived:fact;
    res.writeHead(200,{"content-type":"application/json"});
    res.end(JSON.stringify(data));
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address || typeof address==="string") throw new Error("临时 API 未启动");
  mockHost(dir,id,address.port);
  if(process.platform==="win32"){
    writeFileSync(path.join(dir,"docker.cmd"),'@echo off\r\nif "%~1"=="context" (echo npipe:////./pipe/mock) else (type "%~dp0host.json")\r\n');
  } else {
    writeFileSync(path.join(dir,"docker"),'#!/bin/sh\nif [ "$1" = context ]; then echo unix:///tmp/mock; else cat "$(dirname "$0")/host.json"; fi\n',{mode:0o700});
  }
  const env={PATH:dir+path.delimiter+process.env.PATH};
  const {app,window:page,errors}=await launch(dir,env);
  try {
    await resizeWindow(app,page,1320,820);
    await page.getByRole("button",{name:"个人记忆",exact:true}).click();
    await page.getByText(text,{exact:true}).click({timeout:10000});
    const input=page.getByRole("textbox",{name:"记忆正文"});
    await expect(input).toHaveValue(text);
    await input.fill("发版前检查签名");
    await expect.poll(()=>text).toBe("发版前检查签名");
    text="管理台已修改";
    await input.fill("未保存的草稿");
    await page.getByText("使用最新内容").click();
    await expect(input).toHaveValue(text);
    expect(changes).toBe(1);
    await page.keyboard.press("Escape");
    await page.getByText("发布习惯",{exact:true}).click();
    await expect(input).toHaveCount(0);
    await page.getByRole("button",{name:"管理台已修改",exact:true}).click();
    await expect(input).toHaveValue(text);
    await page.keyboard.press("Escape");
    await page.getByRole("button",{name:/Hindsight 已连接/}).click();
    await expect(page.locator(".settings-pane")).toContainText("hindsight-test");
    await expect(page.locator(".settings-pane")).not.toContainText("导出记忆");
    await expect(page.getByText("记忆模型",{exact:true})).toHaveCount(0);
    const service=page.locator(".service-card");
    await expect(service.getByRole("button",{name:"停止容器"})).toHaveCount(0);
    for(const action of ["重启容器","停止容器"]){
      await service.getByRole("button",{name:"管理服务"}).click();
      await page.getByRole("menuitem",{name:new RegExp(action)}).click();
      const confirm=page.locator(".el-message-box:visible");
      await expect(confirm).toContainText("hindsight-test");
      await expect(confirm).toContainText("test-data");
      await confirm.getByRole("button",{name:"取消"}).click();
      await expect(confirm).toBeHidden();
    }
    await page.getByRole("button",{name:"关闭设置"}).click();
    const plan={name:"hindsight-test",api:address.port,console:9999,automatic:false,model:"llama3"};
    writeFileSync(path.join(dir,"hindsight/binding.json"),JSON.stringify({instance:id,plan}));
    const dialog=await openSettings(page);
    await dialog.getByRole("menuitem",{name:"个人记忆"}).click();
    await expect(dialog.getByTestId("current")).toContainText("本机 Ollama");
    await dialog.getByTestId("new").click();
    await dialog.getByLabel("配置名称").fill("AI+");
    await dialog.getByLabel("服务地址").fill("https://example.test/v1");
    await dialog.getByLabel("新令牌").fill("sample-key");
    await dialog.getByLabel("模型 ID").fill("chat");
    await expect(dialog.getByTestId("test")).toBeEnabled();
    await expect(dialog.getByTestId("apply")).toBeDisabled();
    await dialog.getByLabel("服务地址").fill("https://other.test");
    await expect(dialog.getByLabel("新令牌")).toHaveValue("");
    await expect(dialog.getByTestId("test")).toBeDisabled();
    await page.getByRole("button",{name:"关闭设置"}).click();
    await page.getByRole("button",{name:"放弃更改",exact:true}).click();
    await expect(dialog).toBeHidden();
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    server.close();
    removeDir(dir);
    removeDir(vault);
  }
});

test("MEM-09 UP-01 记忆包只导出到资料仓，两处上传打开同一份清单",async()=>{
  const vault=makeFixtureVault();
  const dir=makeDataDir(vault);
  const remote=makeRepo(vault,makeDataDir());
  const head=git(remote,"rev-parse","main");
  const bytes="PK\x03\x04\0example-test-memory";
  const server=createServer((_req,res)=>res.end("{}"));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address || typeof address==="string") throw new Error("临时 API 未启动");
  mockHost(dir,"b".repeat(64),address.port);
  const fake=path.join(dir,"docker.cjs");
  writeFileSync(fake,`
    const fs=require("node:fs");
    const zip=Buffer.from(${JSON.stringify(bytes)});
    if(process.argv[2]==="context") console.log("unix:///tmp/mock");
    if(process.argv[4]==="container") console.log(fs.readFileSync(__dirname+"/host.json","utf8"));
    if(process.argv.includes("sha256sum")) console.log(require("node:crypto").createHash("sha256").update(zip).digest("hex"));
    if(process.argv[4]==="cp") fs.writeFileSync(process.argv.at(-1),zip);
  `);
  dockerShim(dir,fake);
  writeFileSync(path.join(vault,"article.txt"),"其他资料");
  const {app,window:page,errors}=await launch(dir,{PATH:dir+path.delimiter+process.env.PATH});
  try {
    const picker=page.getByRole("dialog",{name:"选择上传方式"});
    const dialog=page.getByRole("dialog",{name:"导出记忆包"});
    await page.getByRole("button",{name:"上传",exact:true}).click();
    await picker.getByRole("button",{name:"个人记忆"}).click();
    await expect(dialog).toContainText("待导出");
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await dialog.getByRole("button",{name:"导出记忆包"}).click();
    await expect(dialog).toContainText("已导出到资料库",{timeout:15000});
    expect(readFileSync(path.join(vault,"hindsight.zip"),"utf8")).toBe(bytes);
    expect(git(vault,"diff","--cached","--name-only")).toBe("");
    expect(git(remote,"rev-parse","main")).toBe(head);
    await dialog.getByRole("button",{name:"重新导出"}).click();
    await page.locator(".el-message-box:visible").getByRole("button",{name:"取消"}).click();
    await dialog.getByRole("button",{name:"上传",exact:true}).click();
    const panel=page.getByRole("dialog",{name:"上传",exact:true});
    await expect(panel.locator(".changes")).toContainText("hindsight.zip");
    await expect(panel.locator(".changes")).toContainText("article.txt");
    await expect(panel.getByRole("radio")).toHaveCount(0);
    await expect(panel.getByRole("checkbox")).toHaveCount(0);
    await panel.locator(".el-dialog__headerbtn").click();
    await expect(panel).toBeHidden();
    await page.getByRole("button",{name:"上传",exact:true}).click();
    await picker.getByRole("button",{name:"资料库"}).click();
    await expect(panel.locator(".changes")).toContainText("hindsight.zip");
    await panel.getByRole("button",{name:"开始上传"}).click();
    await expect(panel).toContainText("上传完成",{timeout:30000});
    expect(git(remote,"show","main:hindsight.zip")).toBe(bytes);
    expect(git(remote,"show","main:article.txt")).toBe("其他资料");
    expect(git(remote,"rev-parse","main^")).toBe(head);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    server.close();
    removeDir(dir);
    removeDir(vault);
    removeDir(remote);
  }
});
