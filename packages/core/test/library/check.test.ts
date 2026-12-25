import { describe, expect, it, vi } from "vitest";
import { commandInputs } from "../../src/contract/commands.ts";
import { documentBatch } from "../../src/workspace/batch.ts";
import { checkResource, summarize } from "../../src/library/check.ts";
import { githubQuery, newBookmark, repositoryCards, snapshot } from "../../src/library/bookmarks/service.ts";
import { publicAddress, readWeb, webMetadata } from "../../src/library/web.ts";
import type { ResourceDetail } from "../../src/contract/library.ts";

it("WS-06 只重读本目录与后代，兼容无子项的目录及已删除的文章",()=>{
  const article={type:"article" as const,title:"旧",path:"甲/旧.md",key:"a"};
  const section={type:"section" as const,title:"甲",key:"b",indexPath:"甲/_index.md",children:[article]};
  expect(documentBatch([section],[{...section,children:undefined}],{folder:"甲"}).changed).toEqual(["甲/_index.md","甲/旧.md"]);
  expect(documentBatch([],[section],{path:"甲/旧.md"}).changed).toEqual(["甲/旧.md"]);
  expect(documentBatch([],[],undefined)).toMatchObject({bulk:true,reread:true,changed:[]});
});
const binding = "990d4210-acb2-47d4-abbc-fd0c3683b813";
const url = "https://example.com/book?token=secret#chapter";
const input = { binding, type:"bookmark" as const, url };
const info = { title:"测试图书", description:"A practical field guide" };
const answer = { title:"示例", description:"介绍如何搭建开发环境。" };
const model = vi.fn(async () => JSON.stringify(answer));
const ai = { tool:"codex" as const, model:"default", effort:"high" as const };
const repoUrl = "https://github.com/x/abc";
const remote = {full_name:"X/abc",id:1,private:false,stargazers_count:9,forks_count:2,description:"a".repeat(800)+"omit"};
const repoInput = {...input,url:repoUrl};

it("RES-07 仅本次同库同仓的生成结果可取用一次，过期与手填重新核对",async () => {
  const query = vi.fn(async (name:string) => ({...remote,full_name:name}));
  const cards = repositoryCards(query);
  const web = vi.fn(async () => info);
  const card = newBookmark({...repoInput,...answer});
  const prepare = () => summarize(repoInput,ai,model,web,cards);
  vi.useFakeTimers({toFake:["Date"]});
  try {
    await prepare();
    vi.advanceTimersByTime(119999);
    await cards.refresh(card,binding);
    expect(query).toHaveBeenCalledTimes(1);
    await cards.refresh(card,binding);
    expect(query).toHaveBeenCalledTimes(2);
    await prepare();
    vi.setSystemTime(Date.now()+120000);
    await cards.refresh(card,binding);
    expect(query).toHaveBeenCalledTimes(4);
    await prepare();
    await cards.refresh(card,"另一资料库");
    expect(query).toHaveBeenCalledTimes(6);
    await prepare();
    await cards.refresh({...card,description:"已修改"},binding);
    expect(query).toHaveBeenCalledTimes(8);
    await prepare();
    await cards.refresh(newBookmark({...repoInput,...answer,url:"https://github.com/x/other"}),binding);
    expect(query).toHaveBeenLastCalledWith("x/other");
    expect(query).toHaveBeenCalledTimes(10);
    await prepare();
    await cards.refresh(card);
    expect(query).toHaveBeenCalledTimes(12);
  } finally { vi.useRealTimers(); }
});

it("RES-07 私有、身份错位或访问受限的仓库不交给模型",async () => {
  const query = vi.fn().mockResolvedValueOnce({...remote,private:true}).mockResolvedValueOnce({...remote,full_name:"x/other"});
  const web = vi.fn(async () => info);
  const run = vi.fn();
  const cards = repositoryCards(query);
  await expect(summarize(repoInput,ai,run,web,cards)).rejects.toThrow(/公开/);
  await expect(summarize(repoInput,ai,run,web,cards)).rejects.toThrow(/身份/);
  const fetch = vi.spyOn(globalThis,"fetch").mockResolvedValueOnce(new Response("",{status:429}));
  try {
    await expect(summarize(repoInput,ai,run,web)).rejects.toThrow(/受限/);
  } finally { fetch.mockRestore(); }
  expect(web).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it("RES-07 GitHub 接口超时和拒绝不混同于摘要失败",async () => {
  const request = vi.spyOn(globalThis,"fetch")
    .mockRejectedValueOnce(new DOMException("private","TimeoutError"))
    .mockResolvedValueOnce(new Response("",{status:403}));
  try {
    await expect(snapshot(githubQuery(),repoUrl)).rejects.toThrow(/GitHub.*超时/);
    await expect(snapshot(githubQuery(),repoUrl)).rejects.toThrow(/GitHub.*受限/);
    expect(request).toHaveBeenCalledWith("https://api.github.com/repos/x/abc",expect.objectContaining({redirect:"error"}));
  } finally { request.mockRestore(); }
});

it("RES-07 WS-06 识别请求层和服务器超时，普通断网不误报",async () => {
  const direct = Object.assign(new Error("private"),{code:"ETIMEDOUT"});
  const cause = Object.assign(new Error("private"),{code:"UND_ERR_CONNECT_TIMEOUT"});
  const request = vi.spyOn(globalThis,"fetch").mockRejectedValue(new TypeError("offline"))
    .mockResolvedValueOnce(new Response("",{status:408}))
    .mockResolvedValueOnce(new Response("",{status:504}))
    .mockRejectedValueOnce(direct)
    .mockRejectedValueOnce(new TypeError("fetch failed",{cause}));
  try {
    for (let i=0;i<4;i++) await expect(snapshot(githubQuery(),repoUrl)).rejects.toThrow(/GitHub.*超时/);
    await expect(snapshot(githubQuery(),repoUrl)).rejects.toThrow(/无法连接 GitHub/);
  } finally { request.mockRestore(); }
});

it("RES-01 RES-07 模型调用或结果无效仅提示 AI 生成失败",async () => {
  const web = vi.fn(async () => info);
  const run = vi.fn().mockRejectedValueOnce(new Error("secret")).mockResolvedValueOnce("not JSON");
  for (let i=0;i<2;i++) await expect(summarize(input,ai,run,web)).rejects.toThrow(/^AI 生成失败.*中文/);
});

describe("RES-01、RES-07 加入时中文介绍", () => {
  it("只允许单个公开来源或文件展示名", () => {
    const schema = commandInputs["library.summarize"];
    expect(schema.parse(input)).toEqual(input);
    expect(schema.safeParse({...input, url:"file:///test"}).success).toBe(false);
    expect(schema.safeParse({...input, url:"https://a:b@example.org"}).success).toBe(false);
    expect(schema.safeParse({binding,type:"bookmark",fileName:"a.exe"}).success).toBe(false);
    expect(schema.safeParse({binding,type:"tool"}).success).toBe(false);
    expect(schema.safeParse({...input, fileName:"test.exe"}).success).toBe(false);
    expect(schema.safeParse({binding,type:"tool",fileName:"C:\\test.exe"}).success).toBe(false);
    expect(schema.safeParse({binding,type:"tool",fileName:"test.exe"}).success).toBe(true);
  });
  it("调用默认模型和强度，不带网址参数、凭据和浏览历史", async () => {
    const run = vi.fn(async (_: {prompt:string}) => JSON.stringify(answer));
    const web = vi.fn(async () => info);
    expect(await summarize(input,ai,run,web)).toEqual(answer);
    expect(web).toHaveBeenCalledWith(url);
    expect(run).toHaveBeenCalledWith(expect.objectContaining(ai));
    const prompt = run.mock.calls[0][0].prompt;
    expect(prompt).toContain(info.description);
    expect(prompt).toContain(info.title);
    expect(prompt).toContain("收藏");
    const cards = repositoryCards(async () => remote);
    const repo = await summarize({...repoInput,type:"tool"},ai,run,web,cards);
    expect(repo).toEqual(answer);
    expect(web).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[1][0].prompt).toContain("X/abc");
    expect(run.mock.calls[1][0].prompt).toContain("a".repeat(800));
    expect(run.mock.calls[1][0].prompt).not.toContain("omit");
    expect(run.mock.calls[1][0].prompt).toContain("这个工具");
    expect(prompt).not.toContain("secret");
  });
  it("文件只用名称和平台，模型没有给中文时允许手填", async () => {
    const web = vi.fn(async () => info);
    const file = {binding,type:"tool" as const,fileName:"demo.exe",platform:"Windows"};
    expect(await summarize(file,ai,model,web)).toEqual(answer);
    expect(web).not.toHaveBeenCalled();
    await expect(summarize(file,ai,async () => JSON.stringify(info),web)).rejects.toThrow(/中文/);
    await expect(summarize(file,ai,async () => "{}",web)).rejects.toThrow(/中文/);
  });
  it("提取标题和公开简介，不读脚本、正文", () => {
    expect(webMetadata('<title>  A &amp; B </title><meta name="description" content="Intro"><script>private</script>')).toEqual({title:"A & B",description:"Intro"});
    expect(webMetadata('<meta property="og:title" content="标题"><meta property="og:description" content="简介">')).toEqual({title:"标题", description:"简介"});
    expect(webMetadata("无元数据")).toEqual({title:"",description:""});
  });
  it("只访问公开地址，拒绝本机、私网与映射地址", async () => {
    for (const host of ["127.0.0.1","10.0.0.4","169.254.169.254","192.168.1.2","172.19.0.1","::1","::ffff:127.0.0.1","fc00::1","fe80::1","0.0.0.0","100.64.0.2"]) {
      expect(publicAddress(host)).toBe(false);
    }
    expect(publicAddress("8.8.8.8")).toBe(true);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
    await expect(readWeb("http://127.0.0.1")).rejects.toThrow(/公开/);
  });
});
describe("WS-06 各库核对", () => {
  const tool:ResourceDetail = {type:"tool", id:"sample", title:"test", description:"", folder:"", path:"", private:false, inherited:false, version:"v", missing:[], dependencies:[], fileNames:[], files:[]};
  it("网址只核对可达性，文件损坏、引用丢失报错",async () => {
    const web = vi.fn(async () => info);
    const site = {...tool,tool:{kind:"url" as const,url,platform:"",version:"",output:"",usage:"",purpose:"示例"}};
    await checkResource(site,web);
    expect(web).toHaveBeenCalledWith(url,true);
    await checkResource(tool,web);
    expect(web).toHaveBeenCalledTimes(1);
    await checkResource({...tool,bookmark:{name:"阅读",description:"书籍",url,kind:"link",repoId:null,stars:0,forks:0,language:"",license:"",pushedAt:"",fetchedAt:"",note:""}},web);
    expect(web).toHaveBeenCalledTimes(2);
    await expect(checkResource({...tool,damaged:[{path:"缺失"}]},web)).rejects.toThrow(/文件/);
    await expect(checkResource({...tool,missing:["技能"]},web)).rejects.toThrow(/技能/);
  });
});

it("WS-06 仅从所选收藏读取待核对网址，不依赖其它文章的可读性",async () => {
  const { readCheckItem } = await import("../../src/library/check.ts");
  const { WorkspaceFiles } = await import("../../src/vault/workspace.ts");
  const { tempDir, cleanupTempDirs } = await import("../helpers.ts");
  const { unsyncedCard, bookmarkKey, readBookmark } = await import("../../src/library/bookmarks/service.ts");
  const files = new WorkspaceFiles(await tempDir(),()=>{});
  try {
    const id = binding;
    const data = {private:true,folder:"学习",bookmark:unsyncedCard(url,"阅读")};
    await files.create(bookmarkKey(id),JSON.stringify(data));
    const ref = {type:"bookmark" as const,id};
    const row = await readBookmark(files,id);
    const current = {binding,ref,version:row.version};
    expect((await readCheckItem(files,current)).bookmark?.url).toEqual(url);
    await expect(readCheckItem(files,{...current,version:"old"})).rejects.toThrow(/变化/);
  } finally { await cleanupTempDirs(); }
});

it("RES-01 未配置客户端不启动摘要，切库前后的回答均不回填",async () => {
  const { summarizeCard } = await import("../../src/library/check.ts");
  const input={binding,type:"tool" as const,fileName:"editor.exe"};
  const active=vi.fn(()=>binding);
  const status=async()=>({tool:ai.tool,tools:[{tool:ai.tool,path:"codex",outsidePath:false,models:[],version:null}]});
  const run=vi.fn(async()=>JSON.stringify(answer));
  await expect(summarizeCard(input,active,ai,status,undefined)).rejects.toThrow(/配置/);
  await expect(summarizeCard(input,active,ai,async()=>({tool:ai.tool,tools:[]}),run)).rejects.toThrow(/配置/);
  await expect(summarizeCard(input,()=>"new",ai,status,run)).rejects.toThrow(/切换/);
  expect(run).not.toHaveBeenCalled();
  expect(await summarizeCard(input,active,ai,status,run)).toEqual(answer);
  await expect(summarizeCard(input,active,ai,status,async()=>{
    active.mockReturnValue("next");
    return JSON.stringify(answer);
  })).rejects.toThrow(/切换/);
});

it("RES-01 工具的 GitHub 用途不能作为收藏提交的快照", async () => {
  const query=vi.fn(async()=>remote);
  const cards=repositoryCards(query);
  await summarize({...repoInput,type:"tool"},ai,model,undefined,cards);
  const card=await cards.refresh(newBookmark({...repoInput,...answer}),binding);
  expect(card.name).toBe(remote.full_name);
  expect(query).toHaveBeenCalledTimes(2);
});
