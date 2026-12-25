import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { AppError } from "../../src/contract/errors.ts";
import { createRunResources } from "../../src/composition/execution.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { silentLogger } from "../../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

let core: Core;
afterEach(async () => {
  await core?.close();
  await cleanupTempDirs();
});

it("RUN-03 宿主未授权时拒绝打开网址，授权时只转交已确认的地址",async()=>{
  const { workspace } = await setup();
  const openWebsite = vi.fn().mockResolvedValue(undefined);
  const deps = {access:vi.fn(),workspace,write:vi.fn()};
  const url = "https://example.org/diagram";
  await expect(createRunResources(deps).open(url)).rejects.toThrow("无法打开网站");
  await createRunResources({...deps,openWebsite}).open(url);
  expect(openWebsite).toHaveBeenCalledExactlyOnceWith(url);
});

const skill = { scenario:"", inputs:"", steps:[], example:"", result:"" };
async function setup() {
  const root = await makeVault({ "docs/记录.md":"原文" });
  core = await createCore({ vaultPath:root, mode:"test", dataDir:await tempDir(), logger:silentLogger });
  const { workspace } = core;
  const { binding } = await workspace.list();
  const { sourceId } = await workspace.enable({ binding, confirmed:true });
  const show = vi.fn();
  const files = new WorkspaceFiles(root, () => {});
  const api = createRunResources({
    access:(_binding, action) => action(files,""),
    workspace, show,
    write:(_binding, path, body, version) => core.vault.saveDoc(path,body,version),
  });
  return { api, workspace, binding, show, sourceId, files };
}

it("RUN-02 同一结果的待办只写一份，用户编辑后不能覆盖", async () => {
  const { api, workspace, binding, sourceId } = await setup();
  expect(await api.source(binding)).toBe(sourceId);
  const id = randomUUID();
  const save = () => api.save(binding,id,"复核","步骤和版本");
  await save();
  await save();
  const first = await workspace.draft({ binding,id });
  expect(first).toMatchObject({ type:"article",private:true,title:"复核",body:"步骤和版本",kind:"run" });
  expect((await workspace.list()).drafts[0]).toMatchObject({ kind:"run" });
  expect((await workspace.list()).drafts).toHaveLength(1);
  await expect(api.save(binding,id,"复核","不同内容")).rejects.toThrow();
});

it("RUN-05 追加保留原文，过时版本和非文章均拒绝", async () => {
  const { api, binding } = await setup();
  const ref = { type:"article" as const,id:"path:记录.md" };
  const before = await api.article(binding,ref);
  expect(before.body.trim()).toBe("原文");
  await api.append(binding,ref,before.version,"结论");
  await expect(api.append(binding,ref,before.version,"重复")).rejects.toThrow();
  expect((await api.article(binding,ref)).body.trim()).toMatch(/^原文\n\n结论$/);
  await expect(api.article(binding,{ type:"tool",id:randomUUID() })).rejects.toThrow(/文章/);
});

it("RUN-05 解析文章身份后外部修改了文件，拒绝用另一版本生成预览", async () => {
  const { files,api,binding } = await setup();
  const ids = files.ids.bind(files);
  vi.spyOn(files,"ids").mockImplementation(async (folder,suffix)=>{
    if (folder === ".solobase/skills") await fs.writeFile(path.join(files.root,"docs","记录.md"),"新内容");
    return ids(folder,suffix);
  });
  await expect(api.article(binding,{type:"article",id:"path:记录.md"})).rejects.toThrow(/变化/);
});

it("RUN-03 只定位核实过版本及摘要的工具原件，不能传任意路径", async () => {
  const { api, workspace, binding, show, files } = await setup();
  const id = randomUUID();
  const tool = { kind:"file" as const, platform:"Windows", version:"1", purpose:"画图", usage:"画", output:"图", url:"" };
  const draft = { id,type:"tool" as const,title:"绘图",body:"",private:true,folder:"开发",tool,skill };
  const attachment = { path:"draw.exe",base64:"AAEC",purpose:"原件" };
  const saved = await workspace.save({ binding,draft,attachment });
  await workspace.archive({ binding,id,version:saved.version });
  const ref = { type:"tool" as const,id };
  const { version } = await core.library.detail({ binding,ref });
  await expect(api.reveal(binding,ref,version,"../draw.exe")).rejects.toThrow();
  await expect(api.reveal(binding,ref,"旧版",attachment.path)).rejects.toThrow();
  await api.reveal(binding,ref,version,attachment.path);
  const name = show.mock.calls[0][0];
  expect(name).toMatch(/[\\/]draw.exe$/);
  const absent = createRunResources({ access:(_binding,action)=>action(files,""),workspace,write:vi.fn() });
  await expect(absent.reveal(binding,ref,version,attachment.path)).rejects.toThrow(/定位/);
  await expect(api.reveal(binding,{type:"skill",id},version,attachment.path)).rejects.toThrow(/定位/);
  const describe = files.describe.bind(files);
  vi.spyOn(files,"describe").mockImplementationOnce(async (...args)=>{
    const original = await describe(...args);
    await fs.writeFile(name,Buffer.from([3,4,5]));
    return original;
  });
  await expect(api.reveal(binding,ref,version,attachment.path)).rejects.toThrow(/变化/);
  await expect(api.reveal(binding,ref,version,attachment.path)).rejects.toThrow();
  expect(show).toHaveBeenCalledTimes(1);
});

it("RUN-02 非冲突错误不尝试复用或读取已存在的待办",async()=>{
  const { files,binding } = await setup();
  const workspace = { save:vi.fn().mockRejectedValue(new Error("无法访问")),draft:vi.fn() };
  const api = createRunResources({ access:(_binding,action)=>action(files,""), workspace, write:vi.fn() });
  await expect(api.save(binding,randomUUID(),"任务","文本")).rejects.toThrow("无法访问");
  workspace.save.mockRejectedValue(new AppError("cancelled","仓库切换"));
  await expect(api.save(binding,randomUUID(),"任务","文本")).rejects.toThrow("仓库切换");
  expect(workspace.draft).not.toHaveBeenCalled();
});

it("RUN-01 与资料库共用格式核对，未启用前不能为运行分配回执",async()=>{
  const root = await makeVault();
  const files = new WorkspaceFiles(root,()=>{});
  const workspace = { save:vi.fn(),draft:vi.fn() };
  const api = createRunResources({ access:(_binding,action)=>action(files,""),workspace,write:vi.fn() });
  await expect(api.source(randomUUID())).rejects.toThrow("请先启用资料仓库");
});

it("RUN-02 同一回执下已修改标题或可见性，禁止覆盖",async()=>{
  const { api,workspace,binding } = await setup();
  const id = randomUUID();
  const draft = {id,title:"复核",type:"article" as const,skill,body:"文本",private:true,folder:""};
  const first = await workspace.save({binding,draft});
  await expect(api.save(binding,id,"另一个标题",draft.body)).rejects.toThrow();
  await workspace.save({binding,version:first.version,draft:{...draft,private:false}});
  await expect(api.save(binding,id,draft.title,draft.body)).rejects.toThrow();
});
