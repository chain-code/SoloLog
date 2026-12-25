import { randomUUID } from "node:crypto";
import { rename, unlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { bookmarkKey } from "../../src/library/bookmarks/service.ts";
import { LIBRARIES } from "../../src/contract/libraries.ts";
import type { DraftInput } from "../../src/contract/workspace.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { createWorkspace } from "../../src/library/application/collection.ts";
import { resources } from "../../src/library/resources.ts";
import { removal } from "../../src/library/application/maintenance.ts";
import { counts, rememberRoutes, snapshot, validSnapshot } from "../../src/publish/snapshot.ts";
import { approvedDetail, readSource } from "../../src/library/publication.ts";
import { approvedLinks, approvedResource } from "../../src/publish/references.ts";
import { review } from "../../src/site/review.ts";
import { project, type Entry } from "../../src/publish/projection.ts";
import { siteInputs } from "../../src/site/collection.ts";
import { articleInputs } from "../../src/site/articles.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { publicRoutes, registerPage } from "../../src/vault/publicRoutes.ts";
import { initFormat } from "../../src/vault/format.ts";
import { trackedChange } from "../../src/vault/identities.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);
const libraries = LIBRARIES.map(item => item.key);

it("PUB-01 PUB-02 发布侧拿不到私有正文、角色指令与权限", async () => {
  const {files,store} = await setup({"docs/不公开.md":"---\ndraft: true\n---\nPRIVATE_BODY_ONLY"});
  const id = await store("agent","编辑",{agent:{
    role:"核对段落",instructions:"INTERNAL_INSTRUCTIONS_ONLY",permissions:["read"],dependencies:[],example:"示例",
  }});
  const source = await readSource(files);
  const material = JSON.stringify([...source.all.values()]);
  expect(material).not.toContain("PRIVATE_BODY_ONLY");
  expect(material).not.toContain("INTERNAL_INSTRUCTIONS_ONLY");
  expect(source.allowed.find(item=>item.id===id)?.detail?.draft?.agent).toEqual({role:"核对段落",example:"示例"});
  expect(source.allowed.some(item=>item.route==="docs/不公开")).toBe(false);
});

it("PUB-02 核对时展示实际站点地址，空格和大小写与主题路由一致",async()=>{
  const {files} = await setup({"docs/Web 页面.md":"发布试验","hindsight.zip":"MEMORY_PRIVATE_ONLY"});
  const result = await snapshot(files,["docs"]);
  expect(result.items.map(item=>item.route)).toContain("docs/web-页面");
  const inputs = siteInputs(result.record.batch);
  expect(inputs).toHaveProperty(["docs/Web 页面.md"]);
  expect(JSON.stringify(inputs)).not.toMatch(/hindsight\.zip|MEMORY_PRIVATE_ONLY/);
});
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aMsAAAAASUVORK5CYII=","base64");

async function setup(input: Record<string,string | Buffer> = {}) {
  const root = await makeVault(input);
  const files = new WorkspaceFiles(root,()=>{});
  const journal = path.join(await tempDir(),"journal.json");
  const binding = await initFormat(root,files.check);
  const workspace = createWorkspace((_,action)=>action(files,journal),()=>binding,()=>{});
  async function store(type: DraftInput["type"], title:string, extra:Partial<DraftInput> = {}) {
    const draft: DraftInput = { type,title,folder:"示例",id:randomUUID(),private:false,body:"",
      skill:{scenario:"演练",steps:["复现"],inputs:"",example:"",result:""}, ...extra };
    const { id,version } = await workspace.save({binding,draft});
    await workspace.archive({binding,id,version});
    return id;
  }
  return { files,store,root };
}

const tool = { kind:"url" as const,purpose:"在线画图",url:"https://example.org/",platform:"",version:"",usage:"",output:"" };

it("WEB-01 PUB-02 关于页无 special 仍展示原文，旧收藏中不再展示的图片和内链不进入清单", async () => {
  const {files} = await setup({
    "docs/about/_index.md": "# 自由标题\n\n![插图](photo.png)",
    "docs/about/photo.png": png,
    "docs/开源项目收藏/_index.md": "## 阅读\n- [外链](https://reading.example.com/)\n- [关于](../about/)\n- ![旧图](old.png)",
    "docs/开源项目收藏/old.png": png,
  });
  const {record} = await snapshot(files, ["docs"]);
  const inputs = siteInputs(record.batch);
  expect(inputs["docs/about/_index.md"]).toContain('"sbStandalone":"about"');
  expect(inputs["docs/about/_index.md"]).toContain("# 自由标题");
  expect(inputs["docs/开源项目收藏/_index.md"]).not.toContain("reading.example.com");
  expect(record.batch.articles.find(page=>page.route==="docs/开源项目收藏")?.body).toBe("");
  expect(Object.keys(record.assets)).toEqual(["docs/about/photo.png"]);
  expect(record.batch.links).toEqual([]);
});

it("RES-07 PUB-02 网页按正式收藏权限出站，改名后仅使用当前展示名，撤回不从旧页补回",async()=>{
  const url="https://example.org/book";
  const {files}=await setup({"docs/开源项目收藏/_index.md":"[旧标题]("+url+")"});
  const key=bookmarkKey(randomUUID());
  const value={private:false,folder:"阅读",bookmark:{kind:"link",repoId:null,name:"example.org",url,note:"私人笔记",
    title:"图书",description:"图书介绍",stars:0,forks:0,pushedAt:"",fetchedAt:"",language:"",license:""}};
  await files.replace(key,value);
  const current=await snapshot(files,["docs","bookmarks"]);
  const text=JSON.stringify(siteInputs(current.record.batch));
  expect(text).toContain(url);
  expect(text).not.toMatch(/旧标题|私人笔记/);
  const reused=await snapshot(files,["docs"],current.record);
  expect(reused.reused).toContainEqual(expect.objectContaining({library:"bookmarks",title:"图书"}));
  await files.replace(key,{...value,private:true});
  const withdrawn=await snapshot(files,["docs"],current.record);
  expect(JSON.stringify(siteInputs(withdrawn.record.batch))).not.toMatch(/旧标题|图书|example.org/);
});

it("PUB-02 快照核验无效内容、附件缺件、旧归属与过期确认",async()=>{
  const {files} = await setup({"docs/留档.md":"第一版"});
  const old = await snapshot(files,["docs"]);
  const {batch} = old.record;
  const invalid = {...batch,articles:[{route:"../",title:"越界",body:""}]};
  const assets = {"docs/a.png":png.toString("base64")};
  const make = (data:typeof batch,images:Record<string,string>)=>({batch:data,assets:images,digest:sha256Hex(JSON.stringify([data,images]))});
  expect(validSnapshot({})).toBe(false);
  expect(validSnapshot(make(invalid,{}))).toBe(false);
  expect(validSnapshot(make(batch,assets))).toBe(false);
  await files.write("docs/留档.md","改变了的内容");
  await expect(snapshot(files,["docs"],old.record)).rejects.toThrow("留档");
  await expect(rememberRoutes(files,old.record)).rejects.toThrow("留档");
  await files.write("docs/留档.md","第一版");
  await rememberRoutes(files,old.record);
  await trackedChange(files,"留档.md",()=>files.write("docs/留档.md","内容有所改变"),()=>"留档.md");
  expect((await snapshot(files,["docs"],old.record)).items).toMatchObject([{title:"Home",change:"same"},{title:"留档",change:"changed"}]);
  await trackedChange(files,"留档.md",()=>files.write("docs/留档.md","---\ndraft: true\n---\n转私有"),()=>"留档.md");
  await expect(rememberRoutes(files,old.record)).rejects.toThrow("留档");
  expect((await snapshot(files,["docs"],old.record)).forbidden).toContain("留档");
  await files.write("docs/备份.md","无关的文档");
  const [id] = await files.ids(".solobase/routes",".json");
  await files.replace(".solobase/routes/"+id+".json",{type:"skill",routes:["docs/留档"]});
  await trackedChange(files,"留档.md",()=>files.write("docs/留档.md","恢复公开"),()=>"留档.md");
  await expect(snapshot(files,["docs"])).rejects.toThrow("留档");
});

it("PUB-02 缺身份、复验前改动和非目录占用首页均阻止交付", async () => {
  const {files} = await setup({"docs/复验.md":"第一版"});
  const id = randomUUID();
  const unreadable = new WorkspaceFiles(files.root,files.check);
  unreadable.ids = async () => [id];
  await expect(publicRoutes(unreadable)).rejects.toThrow(id);
  await expect(registerPage(files,id,"复验.md","旧版本")).rejects.toThrow("复验.md");
  expect(()=>articleInputs([{title:"占用首页",route:"",body:""}])).toThrow();
  await files.replace(".solobase/mcp.json",{version:1,sourceId:randomUUID()});
  await expect(snapshot(files,["docs"])).rejects.toThrow(/MCP/);
});

it("PUB-02 不确定来源与资料库根目录撤权不生成子页",async()=>{
  const legacy = new WorkspaceFiles(await makeVault(),()=>{});
  await expect(readSource(legacy)).rejects.toThrow(/启用/);
  const {files} = await setup({"_index.md":"主页","docs/_index.md":"---\ndraft: true\n---\n所内目录","docs/子页.md":"不可见"});
  const plan = await snapshot(files,["docs"]);
  expect(plan.items).toMatchObject([{title:"首页",route:""}]);
  expect(siteInputs(plan.record.batch)["_index.md"]).toContain("首页");
  expect(JSON.stringify(plan.record)).not.toMatch(/所内目录|子页/);
  expect(plan.counts[0].reasons).toEqual(["自身私有 1","上级私有 1"]);
  expect(plan.counts[1].reasons).toEqual([]);
  expect(validSnapshot({...plan.record,batch:{...plan.record.batch,articles:[]}})).toBe(false);
  await expect(snapshot(files,["docs"],{...plan.record,digest:""})).rejects.toThrow(/上版记录/);
});

it("PUB-02 文库边界与跨机来源失效可定位",async()=>{
  const {files} = await setup({"docs/_index.md":"首页","docs/手册/_index.md":"---\nspecial: true\n---\n特殊页",
    "docs/手册/正文.md":"已核准","docs/手册/AGENTS.md":"内部文档","docs/仅本人.md":"---\ndraft: true\n---"});
  const old = await snapshot(files,["docs"]);
  expect(siteInputs(old.record.batch)["docs/_index.md"]).toContain("知识库");
  expect(siteInputs(old.record.batch)["docs/手册/_index.md"]).toContain('"special":true');
  expect(old.items.map(item=>item.title)).toEqual(["Home","知识库","手册","正文"]);
  expect(old.forbidden).toContain("仅本人");
  await rememberRoutes(files,old.record);
  const restored = await snapshot(files,["docs"],old.record);
  expect(restored.items).toEqual(old.items.map(item=>({...item,change:"same"})));
  const bytes = files.bytes.bind(files);
  files.bytes = async key=>key==="docs/手册/正文.md" ? undefined : bytes(key);
  await expect(snapshot(files,["docs"],old.record)).rejects.toThrow(/身份|手册/);
});

it("PUB-02 只沿用两端与具体依赖都获准的关联，人工步骤保留",async()=>{
  const {files} = await setup({"docs/测试.md":"[绝对路径](/docs/参考.md) [页内](#这里)","docs/参考.md":"正文"});
  const source = await readSource(files);
  const all = new Map<string,Entry>(source.allowed.map(item=>[item.id,project(item)]));
  const from = {id:"actor",type:"agent" as const};
  const to = {id:"helper",type:"skill" as const};
  const agent = {...from,title:"讲师",route:"agents/讲师",resource:{...from,title:"讲师",route:"agents/讲师",folders:[],
    files:[],private:false,inherited:false,state:"archived" as const,fields:{role:"讲解",example:"",capabilities:[]},approved:["role"]}};
  const target = {...to,route:"skills/讲稿",title:"讲稿"};
  all.set(from.id,agent);
  all.set(to.id,target);
  const [item] = await resources(files,true);
  source.all.set(from.id,{...agent,private:false,inherited:false,aliases:[],version:"1",detail:approvedDetail({...item,...from,dependencies:[to]})});
  source.all.set(to.id,{...target,private:false,inherited:false,aliases:[],version:"1"});
  const links = approvedLinks(all,source,new Set(all.keys()));
  expect(links.every(link=>link.approved)).toBe(true);
  expect(links.map(link=>link.kind)).toEqual(["body","dependency"]);
  expect(approvedResource(agent,all,links)[0].fields).toMatchObject({capabilities:["讲稿"]});
  const accepted = {articles:[],resources:[],skills:[],aliases:[],links:[{from,to:{...to,id:"过期"},kind:"dependency" as const,approved:true}]};
  expect(approvedLinks(all,source,new Set(),accepted)).toEqual([]);
  all.delete("helper");
  expect(approvedLinks(all,source,new Set(all.keys()))).toHaveLength(1);
  const step = {executor:null,action:"确认",output:"结果"};
  const flow = {...agent,id:"flow",type:"workflow" as const,resource:{...agent.resource,type:"workflow" as const,fields:{goal:"执行",input:"输入",steps:[step]}}};
  expect(approvedResource(flow,all,[])[0].fields).toMatchObject({steps:[step]});
  const automatic = {...flow.resource,fields:{...flow.resource.fields,steps:[{...step,executor:to}]}};
  expect(approvedResource({...flow,resource:automatic},all,[])[0].fields).toMatchObject({steps:[{executor:{id:""}}]});
});

it("PUB-02 读取中断后准确提示丢失对象，不猜测删除",async()=>{
  const {files} = await setup({"docs/丢失.md":"正文"});
  const bytes = files.bytes.bind(files);
  files.bytes = async key=>key==="docs/丢失.md" ? undefined : bytes(key);
  await expect(readSource(files)).rejects.toThrow("丢失.md");
  files.bytes = bytes;
  for (const folder of [".solobase/articles",".solobase/deleted"]) {
    const id = randomUUID();
    const ids = WorkspaceFiles.prototype.ids.bind(files);
    let count = 0;
    files.ids = async (dir,ext)=>dir===folder && ++count>1 ? [id] : ids(dir,ext);
    await expect(readSource(files)).rejects.toThrow(id);
  }
});

it("PUB-02 归档包在清点后缺少原件时禁止套用普通列表的降级显示",async()=>{
  const {files,store} = await setup();
  const id = await store("skill","资料");
  const bytes = files.bytes.bind(files);
  let count = 0;
  files.bytes = async key=>key==="skills/"+id+"/SKILL.md" && ++count>1 ? undefined : bytes(key);
  await expect(readSource(files)).rejects.toThrow(/SKILL.md/);
});

it("PUB-02 拒绝不完整的公开说明及编码后的私有地址",async()=>{
  const {files} = await setup({"docs/原件.md":"正文"});
  const [detail] = await resources(files,true);
  for (const type of ["agent","workflow","tool","skill","bookmark"] as const) {
    const item = {...detail,type,route:"测试",aliases:[]};
    expect(()=>project(item)).toThrow("原件");
    expect(()=>project({...item,detail:approvedDetail({...detail,type})})).toThrow("原件");
    if (type==="agent" || type==="tool" || type==="workflow") {
      const draft: DraftInput = {type,id:detail.id,title:detail.title,folder:"",body:"",private:false,
        skill:{scenario:"",steps:[],inputs:"",result:"",example:""}};
      expect(()=>project({...item,detail:approvedDetail({...detail,type,draft})})).toThrow("原件");
    }
  }
  expect(()=>review("地址",encodeURI("/docs/私有"),["docs/私有"])).toThrow("私有");
  expect(()=>review("路径","file:///tmp",[])).toThrow("本机");
});

it("PUB-02 私有标题按实际词与已编码路径核对，不误伤 SoloBase",()=>{
  expect(()=>review("页面","SoloBase 已发布",["B"])).not.toThrow();
  expect(()=>review("页面","secret-note",["Secret Note"])).not.toThrow();
  expect(()=>review("页面","含有私语",["私语"])).toThrow("私语");
  expect(()=>review("页面","请参考 B 的内容",["B"])).toThrow("B");
  expect(()=>review("页面","[说明](docs/secret-note/)",["docs/Secret Note"])).toThrow("Secret Note");
});

it("PUB-02 未选知识库只用已核实旧图片，撤权时旧正文与地址同步复核",async()=>{
  const {files,root} = await setup({
    "docs/手册/使用.md":"[参考](../指引.md) [原站](https://example.org/) ![预览](图.png)",
    "docs/指引.md":"正文","docs/手册/图.png":png,
  });
  const old = await snapshot(files,["docs"]);
  await rememberRoutes(files,old.record);
  const changed = Buffer.concat([png,Buffer.from("新版")]);
  await writeFiles(root,{"docs/手册/图.png":changed});
  const reused = await snapshot(files,["tools"],old.record);
  const active = await snapshot(files,["docs"],old.record);
  expect(reused.record.assets).toEqual(old.record.assets);
  expect(active.record.assets).toEqual({"docs/手册/图.png":changed.toString("base64")});
  expect(active.items.find(item=>item.title==="使用")?.change).toBe("changed");
  expect(reused.record.batch.links).toMatchObject([{approved:true,kind:"body"}]);
  await trackedChange(files,"指引.md",()=>writeFiles(root,{"docs/指引.md":"---\ndraft: true\n---\n撤回"}),()=>"指引.md");
  await expect(snapshot(files,["tools"],old.record)).rejects.toThrow(/使用/);
});

it("PUB-02 私有目录里的图片、假冒图片的程序文件与未审核附件阻止上线",async()=>{
  const {files,root} = await setup({"docs/正文.md":"![](内部/图.png)","docs/内部/_index.md":"---\ndraft: true\n---",
    "docs/内部/图.png":png,"docs/伪装.png":"MZ\0\0\0脚本"});
  await expect(snapshot(files,["docs"])).rejects.toThrow(/正文.*图片缺失或已转私有/);
  await writeFiles(root,{"docs/正文.md":"![](伪装.png)"});
  await expect(snapshot(files,["docs"])).rejects.toThrow(/伪装/);
  await writeFiles(root,{"docs/正文.md":"![](示意.svg)","docs/示意.svg":"<svg onload='x'></svg>"});
  await expect(snapshot(files,["docs"])).rejects.toThrow(/示意/);
  await writeFiles(root,{"docs/示意.svg":"<svg></svg>"});
  expect((await snapshot(files,["docs"])).record.assets).toHaveProperty(["docs/示意.svg"]);
  await writeFiles(root,{"docs/正文.md":"![](图.jpg)","docs/图.jpg":Buffer.from("ffd8ffe0","hex")});
  expect((await snapshot(files,["docs"])).record.assets).toHaveProperty(["docs/图.jpg"]);
  await writeFiles(root,{"docs/图.jpg":"not-jpeg"});
  await expect(snapshot(files,["docs"])).rejects.toThrow("图.jpg");
});

it("PUB-02 快照复验旧地址、沿用别名和撤回后的网址",async()=>{
  const {files} = await setup({"docs/步骤.md":"---\naliases: [/docs/旧页/]\n---\n[看图](https://example.org/)"});
  await storeUrl(files);
  const old = await snapshot(files,libraries);
  expect(old.items.find(item=>item.library==="bookmarks")?.title).toBe("org/tool");
  expect(old.counts[1]).toEqual({library:"bookmarks",visible:1,excluded:0,reasons:[]});
  expect(JSON.stringify(siteInputs(old.record.batch))).toContain("org/tool");
  const reused = await snapshot(files,["skills"],old.record);
  expect(reused.record.batch.aliases).toEqual(old.record.batch.aliases);
  await files.replace(".solobase/categories/bookmarks/开发/_index.json",{private:true});
  const revoked = await snapshot(files,["skills"],old.record);
  expect(revoked.withdrawn).toMatchObject([{title:"org/tool"}]);
  expect(revoked.forbidden).toContain("https://github.com/org/tool");
  await files.write("docs/步骤.md","文章正文 https://github.com/org/tool");
  await expect(snapshot(files,["docs"])).rejects.toThrow(/步骤/);
});

it("PUB-02 排除计数区分自身和上级，不能列私有名称",async()=>{
  const {files} = await setup({"docs/限阅.md":"---\ndraft: true\n---","docs/内部/_index.md":"---\ndraft: true\n---",
    "docs/内部/内部页.md":"正文","docs/对外.md":"正文"});
  await storeUrl(files);
  const values = await counts(files);
  expect(values[0]).toEqual({library:"docs",visible:2,excluded:2,reasons:["自身私有 1","上级私有 1"]});
  expect(values[1].reasons).toEqual([]);
});

async function storeUrl(files:WorkspaceFiles) {
  await files.replace(bookmarkKey(randomUUID()),{private:false,folder:"开发",bookmark:{repoId:4,name:"org/tool",
    url:"https://github.com/org/tool",note:"",stars:0,forks:0,description:"仓库",language:"",pushedAt:"",fetchedAt:"",license:""}});
}

it("PUB-02 WEB-01 六库只交付获准字段、依赖、别名、已引用图片和首页", async () => {
  const {files,store} = await setup({
    "docs/公开/_index.md":"---\nweight: 2\nspecial: true\n---\n分栏内容",
    "docs/公开/起步.md":"---\naliases: [/docs/旧手册/]\n---\n[下一页](指南.md) ![](图.png)",
    "docs/公开/指南.md":"已审正文", "docs/公开/图.png":png,"docs/公开/其他.png":png,
    "docs/私有/_index.md":"---\ndraft: true\n---","docs/私有/内参.md":"保密内容",
    "docs/隔离.md":"---\ndraft: true\n---","docs/AGENTS.md":"AI约定",
  });
  const id = await store("tool","画图",{tool});
  await store("skill","教程");
  const actor = await store("agent","讲师",{agent:{instructions:"内部指令",permissions:["write"],role:"答疑",example:"提问",
    dependencies:[{type:"tool",id}]}});
  await store("workflow","培训",{workflow:{goal:"入门",input:"问题",steps:[{action:"解答",executor:{type:"agent",id:actor},output:"答案"}]}});
  await files.replace(bookmarkKey(randomUUID()),{private:false,folder:"",bookmark:{repoId:9,name:"org/repo",url:"https://github.com/org/repo",
    description:"示例库",language:"TS",stars:99,forks:2,pushedAt:"",fetchedAt:"",license:"MIT",note:"个人备注"}});
  const plan = await snapshot(files,libraries);
  expect(await counts(files)).toEqual(plan.counts);
  expect(plan.counts[0]).toMatchObject({visible:4,excluded:2});
  expect(plan.counts[0].reasons).toEqual(["自身私有 1","上级私有 1"]);
  expect(plan.counts.slice(1).every(item => item.visible === 1)).toBe(true);
  expect(plan.items).toHaveLength(9);
  expect(plan.items.find(item=>item.library==="bookmarks")?.title).toBe("org/repo");
  const inputs = siteInputs(plan.record.batch);
  expect(inputs["_index.md"]).toContain("首页正文");
  expect(inputs["docs/公开/_index.md"]).toContain('"special":true');
  expect(inputs["docs/公开/起步.md"]).toContain('"relations":["docs/公开/指南"]');
  expect(inputs["docs/公开/起步.md"]).toContain("/docs/旧手册/");
  expect(inputs["agents/示例/讲师.md"]).toContain("画图");
  expect(JSON.parse(inputs["tools/示例/画图.md"]).files).toEqual([]);
  expect(inputs["skills/示例/教程.md"]).toContain("复现");
  expect(inputs["workflows/示例/培训.md"]).toContain('"performer":"讲师"');
  expect(Object.values(inputs).join()).toContain('"stars":99');
  expect(JSON.stringify(plan.record)).not.toMatch(/个人备注|内部指令|保密内容|AI约定|instructions\.md/);
  expect(JSON.parse(inputs["skills/示例/教程.md"]).files).toEqual([{displayName:"SKILL.md",purpose:expect.any(String)}]);
  expect(plan.record.assets).toEqual({"docs/公开/图.png":png.toString("base64")});
  expect(plan.forbidden).toContain("内参");
  expect(validSnapshot(JSON.parse(JSON.stringify(plan.record)))).toBe(true);
  expect(validSnapshot({...plan.record,assets:{}})).toBe(false);
  expect(validSnapshot({})).toBe(false);
  expect(await files.ids(".solobase/routes",".json")).toEqual([]);
  await rememberRoutes(files,plan.record);
  await rememberRoutes(files,plan.record);
  expect((await verifyInventory(files)).join()).toContain(".solobase/routes/");
  expect((await snapshot(files,libraries)).fingerprint).toEqual(plan.fingerprint);
  await files.replace(".solobase/categories/agents/示例/_index.json",{private:true});
  const partial = await snapshot(files,["tools"],plan.record);
  const input = siteInputs(partial.record.batch);
  expect(input["workflows/示例/培训.md"]).not.toMatch(/讲师|performer|relations/);
  expect(partial.items[0].change).toBe("changed");
  expect(input["tools/示例/画图.md"]).not.toContain("讲师");
});

it("PUB-02 A 更新、D 新增、B 强制撤下、C 原样沿用。全库重读不接纳未选择的新内容", async () => {
  const {files,root,store} = await setup({"docs/A.md":"旧文"});
  await store("tool","工具B",{tool});
  const skill = await store("skill","技能C");
  const old = await snapshot(files,libraries);
  await rememberRoutes(files,old.record);
  await trackedChange(files,"A.md",()=>writeFiles(root,{"docs/A.md":"新版","docs/D.md":"新增"}),()=>"A.md");
  await files.replace(".solobase/categories/tools/示例/_index.json",{private:true});
  const changed = await snapshot(files,["docs"],old.record);
  await files.replace(".solobase/skills/"+skill+".json",{...JSON.parse((await files.bytes(".solobase/skills/"+skill+".json"))!.toString()),folder:"新版分类"});
  await store("skill","新增技能");
  const plan = await snapshot(files,["docs"],old.record);
  expect(plan.fingerprint).not.toBe(changed.fingerprint);
  expect(plan.items.map(item=>item.change)).toEqual(["same","changed","added"]);
  expect(plan.reused).toEqual([{library:"skills",title:"技能C",route:"skills/示例/技能c"}]);
  expect(plan.withdrawn).toContainEqual({library:"tools",title:"工具B",route:"tools/示例/工具b"});
  const output = siteInputs(plan.record.batch);
  expect(output["docs/A.md"]).toContain("新版");
  expect(output["skills/示例/技能C.md"]).toBeTruthy();
  expect(JSON.stringify(output)).not.toMatch(/工具B|新版分类|新增技能/);
  await trackedChange(files,"A.md",()=>files.write("docs/A.md","[管理工具](https://example.org/)"),()=>"A.md");
  await expect(snapshot(files,["docs"],old.record)).rejects.toThrow(/docs\/A/);
});

it("PUB-02 缺件阻止，确认删除后回收旧页、别名和图片；已撤下地址不可被同名资源夺用", async () => {
  const {files,root} = await setup({"docs/原稿.md":"---\naliases: [/docs/别称/]\n---\n![](图.png)","docs/图.png":png});
  const old = await snapshot(files,["docs"]);
  await rememberRoutes(files,old.record);
  const move = (from:string,to:string) => rename(path.join(root,"docs",from),path.join(root,"docs",to));
  await trackedChange(files,"原稿.md",()=>move("原稿.md","改名.md"),()=>"改名.md");
  const next = await snapshot(files,["docs"],old.record);
  expect(siteInputs(next.record.batch)["docs/改名.md"]).toContain("/docs/原稿/");
  await rememberRoutes(files,next.record);
  expect([...(await publicRoutes(files)).values()][0].routes).toContain("docs/改名");
  await move("图.png","隐藏.png");
  await expect(snapshot(files,["skills"],next.record)).rejects.toThrow(/图.png/);
  await trackedChange(files,"改名.md",()=>unlink(path.join(root,"docs","改名.md")),()=>undefined);
  const dropped = await snapshot(files,["skills"],next.record);
  expect(dropped.record.assets).toEqual({});
  expect(dropped.forbidden).toContain("docs/别称");
  expect(dropped.withdrawn.map(item=>item.route)).toEqual(expect.arrayContaining(["docs/原稿","docs/改名","docs/别称"]));
  await writeFiles(root,{"docs/原稿.md":"新身份"});
  await expect(snapshot(files,["docs"],dropped.record)).rejects.toThrow(/地址/);
});

it("PUB-02 未选的旧正文写明新转私有标题时定位来源，不能只删关系", async () => {
  const {files,store} = await setup({"docs/备忘.md":"请查看机密资料"});
  await store("skill","机密资料");
  const old = await snapshot(files,libraries);
  await files.replace(".solobase/categories/skills/示例/_index.json",{private:true});
  expect((await snapshot(files,["skills"])).items).toEqual([]);
  await expect(snapshot(files,["tools"],old.record)).rejects.toThrow(/备忘/);
});

it("PUB-02 收藏缺少原件不能当作确认删除", async () => {
  const {files,root} = await setup();
  const key = bookmarkKey(randomUUID());
  await files.replace(key,{private:false,folder:"",bookmark:{repoId:7,name:"x/y",url:"https://github.com/x/y",note:"",stars:0,forks:0,
    description:"案例",language:"",pushedAt:"",fetchedAt:"",license:""}});
  const [item] = await resources(files,true);
  const old = await snapshot(files,["bookmarks"]);
  await rememberRoutes(files,old.record);
  const removed = removal(item);
  for (const [name,data] of removed) await files.create(name,data);
  await expect(verifyInventory(files)).rejects.toThrow(item.id);
  for (const name of removed.keys()) await unlink(path.join(root,name));
  await unlink(path.join(root,key));
  await expect(snapshot(files,["docs"],old.record)).rejects.toThrow(/身份|缺失/);
  for (const [name,data] of removal(item)) await files.create(name,data);
  expect((await snapshot(files,["docs"],old.record)).withdrawn).toMatchObject([{title:"x/y"}]);
});

it.each(["---\ndraft: true\n","---\ndraft: ???\n---","---\nDraft: true\ndraft: false\n---","---\ntitle: [\n---","---\na: &x false\ndraft: *x\n---",
  Buffer.from([0xff,0xfe,0x61]),"token=secret012345","![](../private.png)","![](tool.exe)","![](https://example.org/logo.png?key=private)"])(
  "PUB-02 不能确认正文或附件时精确定位并停止 %s",async body => {
    const {files} = await setup({"docs/风险.md":body});
    await expect(snapshot(files,["docs"])).rejects.toThrow(/风险/);
  });

it("PUB-01 PUB-02 自动带上有内容的首页和目录，私有父级禁止进入批次",async()=>{
  const {files}=await setup({"docs/分组/_index.md":"第一版","docs/empty/_index.md":"---\ntitle: 空目录\n---",
    "docs/受限/_index.md":"---\ncascade:\n  draft: true\n---\n","docs/受限/草稿.md":"不应出现"});
  const plan=await snapshot(files,["docs"]);
  expect(plan.items.map(item=>item.route)).toEqual(["","docs/分组"]);
  expect(plan.counts[0].visible).toBe(2);
  expect(JSON.stringify(plan.record)).not.toContain("不应出现");
  await rememberRoutes(files,plan.record);
  await files.write("_index.md","---\ntitle: Home\n---\n第二版");
  const after=await snapshot(files,["docs"],plan.record);
  expect(after.items.find(row=>row.route==="")?.change).toBe("changed");
  expect(after.items.find(row=>row.route==="docs/分组")?.change).toBe("same");
});

it("WEB-01 LINK-01 正式归档后自动生成展示名、反向依赖和中文同权排序，保留旧 Book 标记",async()=>{
  const {files,store}=await setup({"docs/一.md":"---\nbookHidden: true\nbookSearchExclude: true\nbookToc: false\n---\n正文","docs/阿.md":"正文"});
  const id = await store("tool","C++ 工具",{tool});
  await store("agent","讲师",{agent:{role:"演示",instructions:"内部指令",example:"提问",permissions:[],dependencies:[{type:"tool",id}]}});
  const plan=await snapshot(files,libraries);
  const input=siteInputs(plan.record.batch);
  const route=plan.record.batch.resources.find(r=>r.id===id)!.route;
  expect(plan.items.find(r=>r.title==="C++ 工具")?.route).toBe("tools/示例/c++-工具");
  const meta=(key:string)=>JSON.parse(input[key+".md"].split("\n")[0]);
  expect(meta("docs/一")).toMatchObject({bookHidden:true,bookSearchExclude:true,bookToc:false});
  expect(meta("docs/一").sbRank).toBeLessThan(meta("docs/阿").sbRank);
  expect(meta(route).incoming).toEqual(["agents/示例/讲师"]);
  expect(meta("agents/示例/讲师").relations).toEqual([route]);
  expect(meta("agents/示例/讲师").files).toEqual(expect.arrayContaining([expect.objectContaining({displayName:"agent.yaml"})]));
  expect(JSON.stringify(input)).not.toMatch(/内部指令|instructions\.md/);
});


it("LINK-01 正文跨库引用支持来回跳转，同名身份由公开地址解析",async()=>{
  const {files,store}=await setup({"docs/讲解.md":"[工具](/tools/示例/画图/)"});
  const id=await store("tool","画图",{tool});
  const all=await resources(files);
  const {relations}=await import("../../src/library/relations/service.ts");
  const article=all.find(item=>item.type==="article")!;
  expect(await relations(files,all,article)).toMatchObject([{incoming:false,target:{id}}]);
  expect(await relations(files,all,all.find(item=>item.id===id)!)).toMatchObject([{incoming:true,target:{id:article.id}}]);
  const site=siteInputs((await snapshot(files,libraries)).record.batch);
  expect(JSON.parse(site["tools/示例/画图.md"]).incoming).toEqual(["docs/讲解"]);
});
it("WEB-01 OSS 公开图像处理参数可保留，签名及混入的未知参数仍拦截",async()=>{
  const {files}=await setup({"docs/图.md":"![图](https://example.org/a.png?x-oss-process=image/resize,w_500)"});
  expect((await snapshot(files,["docs"])).items).toHaveLength(2);
  await files.write("docs/图.md","![](https://example.org/a.png?x-oss-process=image/resize,w_500&Signature=123)");
  await expect(snapshot(files,["docs"])).rejects.toThrow("图片");
});

it("PUB-02 旧文章扩展名前的空格按 Hugo 保留末尾短横线，不更名、不合并同名页",async()=>{
  const {files}=await setup({"docs/笔记 .md":"甲","docs/笔记.md":"乙"});
  const result=await snapshot(files,["docs"]);
  expect(result.items.map(item=>item.route)).toEqual(expect.arrayContaining(["docs/笔记-","docs/笔记"]));
  expect(siteInputs(result.record.batch)).toHaveProperty(["docs/笔记 .md"]);
});
