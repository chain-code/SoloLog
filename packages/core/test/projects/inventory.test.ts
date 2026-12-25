import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import { projectInputs, type ProjectAsset } from "../../src/contract/projects.ts";
import { unavailableAi } from "../../src/ai/backend.ts";
import { silentLogger } from "../../src/logger.ts";
import { approvedDetail } from "../../src/library/publication.ts";
import { project } from "../../src/publish/projection.ts";
import { skillInputs } from "../../src/site/skills.ts";
import { projectSkill, skillEntry } from "../../src/library/catalog/skill.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

const entry = ".agents/skills/check/SKILL.md";
const custom = "---\nname: check\ndescription: 查版本\n---\n\n# 项目内说明\n\n## 对照\n原来的段落\n";
let core:Core;
afterEach(async () => {
  await core?.close();
  await cleanupTempDirs();
});

async function setup(extra:Record<string,string>={}) {
  const root = await makeVault();
  const repo = await tempDir();
  await writeFiles(repo,{[entry]:custom,".agents/skills/check/refs/about.md":"配套说明",...extra});
  const projectModel = vi.fn();
  core = await createCore({ vaultPath:root,mode:"test",dataDir:await tempDir(),logger:silentLogger,projectModel,
    ai:deps=>({...unavailableAi(deps),async status(){
      const tool=deps.settings().ai.tool;
      return {tool,tools:[{tool,path:"fake",outsidePath:false,models:[],version:null}]};
    }}),
    installProbe:async()=>({version:"test",skill:true,readOnlyAgent:true}) });
  const { projects,workspace,library } = core;
  const { binding } = await workspace.list();
  await workspace.enable({binding,confirmed:true});
  const {ticket} = await projects.select(repo);
  const {id:projectId} = await projects.bind({ticket,name:"开发"});
  const scan = () => projects.scan({projectId});
  const select = ({id,version}:ProjectAsset) => ({projectId,id,version});
  return { root,repo,projects,library,workspace,binding,projectModel,scan,select,projectId };
}

it("PROJ-07、08 只用绑定的当前清单读取原件，自定义章节和配套文件完整，拒绝越界与旧版本",async()=>{
  const {repo,projects,projectModel,scan,select,projectId} = await setup();
  const [row] = await scan();
  expect(row).toMatchObject({type:"skill",title:"check",description:"查版本"});
  expect(row).not.toHaveProperty("draft");
  expect(JSON.stringify(row)).not.toContain(repo);
  const key = select(row);
  const item = await projects.original(key);
  expect(item.draft.body).toBe(custom);
  expect((await projects.file({...key,path:"refs/about.md"})).text).toBe("配套说明");
  await writeFile(path.join(repo,entry),custom+"原件变化");
  await expect(projects.original(key)).rejects.toThrow(/变化/);
  await writeFile(path.join(repo,entry),custom);
  await expect(projects.file({...key,path:"../SKILL.md"})).rejects.toThrow();
  await expect(projects.original({...key,id:"../other"})).rejects.toThrow(/清单已失效/);
  expect(projectInputs["projects.scan"].safeParse({projectId,root:repo}).success).toBe(false);
  await writeFile(path.join(repo,entry),custom+"补充\n");
  await expect(projects.store(key)).rejects.toThrow();
  await scan();
  await expect(projects.original(key)).rejects.toThrow();
  expect(projectModel).not.toHaveBeenCalled();
});

it("PROJ-09 私有独立收录保留原文、附件和归档凭证，重试不重复，不生成待办",async()=>{
  const {repo,projects,library,workspace,binding,scan,select} = await setup();
  const key = select((await scan())[0]);
  const saved = (await projects.store(key)).library!;
  expect(saved.state).toBe("in");
  expect((await projects.store(key)).library).toEqual(saved);
  expect((await scan())[0].library).toEqual(saved);
  const ref = {type:"skill" as const,id:saved.id};
  const detail = await library.detail({binding,ref});
  expect(detail.draft).toMatchObject({private:true,body:custom,title:"check"});
  expect(detail.files.map(f=>f.path)).toEqual(["SKILL.md","refs/about.md"]);
  expect((await library.file({binding,ref,version:detail.version,path:"SKILL.md"})).text).toBe(custom);
  expect((await workspace.list()).drafts).toEqual([]);
  expect(await library.list({binding})).toContainEqual(expect.objectContaining(ref));
  expect(await readFile(path.join(repo,entry),"utf8")).toBe(custom);
  const changed = await library.update({binding,ref,version:saved.version,draft:{...detail.draft!,body:custom+"后续修改\n"}});
  expect(changed.draft?.body).toBe(custom+"后续修改\n");
  await expect(projects.store(key)).rejects.toThrow(/库中版本已变化/);
});

it("PROJ-09 先比较再确认，已改动版本不可覆盖，更新同一资源并保留历史",async()=>{
  const {repo,projects,library,binding,scan,select} = await setup();
  const first = (await projects.store(select((await scan())[0]))).library!;
  const ref = {type:"skill" as const,id:first.id};
  await writeFile(path.join(repo,entry),custom+"新的段落\n");
  const [row] = await scan();
  expect(row.library?.state).toBe("diff");
  const key = select(row);
  await expect(projects.store(key)).rejects.toThrow();
  await expect(projects.store({...key,confirmVersion:first.version})).rejects.toThrow();
  const diff = await projects.compare(key);
  expect(diff.find(x=>x.path==="SKILL.md")?.after?.text).toContain("新的段落");
  await library.createFolder({binding,type:"skill",parent:"",name:"常用"});
  const moved = await library.update({binding,ref,version:first.version,folder:"常用"});
  await expect(projects.store({...key,confirmVersion:first.version})).rejects.toThrow();
  const again = select((await scan())[0]);
  await projects.compare(again);
  const result = await projects.store({...again,confirmVersion:moved.version});
  expect(result.library).toMatchObject({id:first.id,state:"in"});
  expect((await library.detail({binding,ref})).folder).toBe("常用");
  expect((await library.history({binding,ref})).length).toBeGreaterThanOrEqual(2);
  expect((await scan())[0].library).toEqual(result.library);
});

it("PROJ-08 标准定义复用五段解析，附加章节与无文件头的技能全文保留",()=>{
  const fields = {scenario:"说明",inputs:"",result:"",steps:["第一步"],example:""};
  const original = skillEntry("sample",fields,[]);
  expect(projectSkill(original,[],"备用")).toEqual({title:"sample",skill:fields,body:""});
  const other = original.replace("## 需要提供","## 额外说明\n\n额外\n\n## 需要提供");
  expect(projectSkill(other,[],"备用").body).toBe(other);
  expect(projectSkill("# 文档\n\n自定义",[],"备用")).toMatchObject({title:"备用",body:"# 文档\n\n自定义"});
});

it("PROJ-08、09 四类原件分别归库，保留依赖、工作流原配置和二进制，项目解绑使清单失效",async()=>{
  const {root,projects,library,binding,scan,select,projectId} = await setup({
    ".claude/agents/review.md":"---\nname: review\ndescription: 复核\nskills: [check]\n---\n逐条给出证据",
    "workflows/workflow.yaml":"name: 核对\ngoal: 发布\ninput: 当前环境\nsteps:\n  - {executor: review, action: 核对, output: 报告}\n  - {action: 确认, output: 结论}",
    "tools/zip.exe":"binary\0EXE","tools/zip.dll":"binary\0DLL",
  });
  const rows = await scan();
  expect(rows).toHaveLength(4);
  const ids = new Map<string,string>();
  for (const row of rows.toReversed()) {
    const key = select(row);
    if (row.type==="tool") expect((await projects.file({...key,path:"zip.exe"})).text).toBeUndefined();
    const result = await projects.store(key);
    expect(result.library?.state).toBe("in");
    ids.set(row.type,result.library!.id);
  }
  const details = (type:ProjectAsset["type"])=>library.detail({binding,ref:{type,id:ids.get(type)!}});
  const workflow = await details("workflow");
  expect(workflow.dependencies).toEqual([{type:"agent",id:ids.get("agent")}]);
  expect(workflow.fileNames).toContain("original/workflow.yaml");
  expect((await details("agent")).dependencies).toEqual([{type:"skill",id:ids.get("skill")}]);
  expect((await details("tool")).fileNames).toEqual(["tool.yaml","zip.exe","zip.dll"]);
  expect((await scan()).every(row=>row.library?.state==="in")).toBe(true);
  for (const type of ["agent","workflow","tool"] as const) {
    const detail=await details(type);
    const entry=project({...detail,detail:approvedDetail(detail),route:type+"/sample",aliases:[]});
    expect(entry.resource).toMatchObject({type,title:detail.title});
  }
  await unlink(path.join(root,"tools/zip/zip.dll"));
  expect((await scan()).find(row=>row.type==="tool")?.library?.state).toBe("diff");
  const agent = await details("agent");
  const input = structuredClone(agent.draft!);
  input.agent!.instructions = "库中另有修改";
  await library.update({binding,ref:{type:"agent",id:agent.id},version:agent.version,draft:input});
  expect((await scan()).find(row=>row.type==="agent")?.library?.state).toBe("diff");
  await projects.unbind(projectId);
  await expect(projects.original(select(rows[0]))).rejects.toThrow();
});

it("PROJ-04、09 收录的普通 Markdown 仍可通过原安装计划新增，不丢自定义段落或附件",async()=>{
  const {projects,scan,select,binding} = await setup();
  const {library} = await projects.store(select((await scan())[0]));
  const target = await tempDir();
  const {ticket} = await projects.select(target);
  const {id:projectId} = await projects.bind({ticket,name:"另一项目"});
  const plan = await core.install.plan({projectId,binding,ref:{type:"skill",id:library!.id},client:"codex"});
  expect(plan.paths).toHaveLength(4);
  await core.install.confirm({ticket:plan.ticket,confirmed:true});
  expect(await readFile(path.join(target,plan.paths[0]),"utf8")).toContain("# 项目内说明");
  expect(await projects.scan({projectId})).toMatchObject([{title:"check",library:{id:library!.id,state:"in"}}]);
  const file = path.join(target,plan.paths[0]);
  await writeFile(file,await readFile(file,"utf8")+"修改安装副本\n");
  const [changed] = await projects.scan({projectId});
  expect(changed.library?.state).toBe("diff");
  const request = {projectId,id:changed.id,version:changed.version};
  expect((await projects.compare(request))[0].after?.text).toContain("修改安装副本");
  await projects.store({...request,confirmVersion:changed.library!.version});
  expect(await projects.scan({projectId})).toMatchObject([{title:"check",library:{id:library!.id,state:"in"}},{title:"check",library:{id:library!.id,state:"diff"}}]);
});

it("PROJ-04、09 纯正文 Skill 安装副本补足客户端所需名称和说明，项目原文与入库副本不改动",async()=>{
  const raw = "# 本地核对\r\n\r\n先看使用说明。\r\n";
  const {projects,repo,scan,select,library,binding}=await setup({[entry]:raw});
  const {id}=(await projects.store(select((await scan())[0]))).library!;
  const target=await tempDir();
  const {id:projectId}=await projects.bind({ticket:(await projects.select(target)).ticket,name:"另一项目"});
  const ref={type:"skill" as const,id};
  const plan=await core.install.plan({projectId,binding,ref,client:"codex"});
  await core.install.confirm({ticket:plan.ticket,confirmed:true});
  const copy=await readFile(path.join(target,plan.paths[0]),"utf8");
  expect(copy).toContain("name: check");
  expect(copy).toContain("description: check");
  expect(copy.endsWith(raw)).toBe(true);
  expect((await projects.scan({projectId}))[0].library?.state).toBe("in");
  expect((await library.detail({binding,ref})).draft?.body).toBe(raw);
  expect(await readFile(path.join(repo,entry),"utf8")).toBe(raw);
});

it("PROJ-09 比较后项目变化停止，下一轮只展示二进制摘要，不因本机重复操作增加副本",async()=>{
  const {projects,root,repo,scan,select,library,binding} = await setup({"tools/app.exe":"MZ\0v1"});
  const tool = async()=>select((await scan()).find(item=>item.type==="tool")!);
  const id = (await projects.store(await tool())).library!.id;
  const meta=path.join(root,".solobase/tools/"+id+".json");
  const prior=JSON.parse(await readFile(meta,"utf8"));
  await writeFile(meta,JSON.stringify({...prior,added:0,note:"留用"}));
  await writeFile(path.join(repo,"tools/app.exe"),"MZ\0v2");
  const key = await tool();
  const [diff] = await projects.compare(key);
  expect(diff.path).toBe("app.exe");
  expect(diff.after?.text).toBeUndefined();
  expect(diff.before?.digest).not.toBe(diff.after?.digest);
  await writeFile(path.join(repo,"tools/app.exe"),"MZ\0v3");
  const original = await library.detail({binding,ref:{type:"tool",id}});
  await expect(projects.store({...key,confirmVersion:original.version})).rejects.toThrow();
  const next = await tool();
  await projects.compare(next);
  expect((await projects.store({...next,confirmVersion:original.version})).library).toMatchObject({id,state:"in"});
  expect((await library.history({binding,ref:{type:"tool",id}}))).toHaveLength(1);
  expect(await library.detail({binding,ref:{type:"tool",id}})).toMatchObject({added:0,note:"留用"});
});

it("PROJ-09 未比较或版本不正确不能修改，清单清除后旧请求失效",async()=>{
  const {projects,scan,select}=await setup();
  const key=select((await scan())[0]);
  await expect(projects.compare(key)).rejects.toThrow();
  await expect(projects.store({...key,confirmVersion:"未确认"})).rejects.toThrow();
  projects.reset();
  await expect(projects.file({...key,path:"SKILL.md"})).rejects.toThrow(/清单已失效/);
  expect(()=>projectSkill("",[],"a")).toThrow(/空/);
  expect(()=>projectSkill("---\nname: [\n---\n正文",[],"a")).toThrow(/文件头/);
});

it("PROJ-09、PUB-01 自定义 Skill 改为公开仅投影描述，不发送原始 Markdown",async()=>{
  const {projects,library,binding,scan,select}=await setup();
  const {library:saved}=await projects.store(select((await scan())[0]));
  const ref={type:"skill" as const,id:saved!.id};
  const detail=await library.visibility({binding,ref,version:saved!.version,private:false});
  const page=project({...detail,detail:approvedDetail(detail),route:"skills/check",aliases:[]});
  const published=skillInputs([page.skill!]);
  expect(published["skills/check.md"]).toContain("查版本");
  expect(JSON.stringify(published)).not.toContain("原来的段落");
});

it("PROJ-09 库内改名仍归属原件，删除后可以再次收录，旧身份和历史不能复用",async()=>{
  const {projects,library,binding,scan,select}=await setup();
  const first=(await projects.store(select((await scan())[0]))).library!;
  const ref={type:"skill" as const,id:first.id};
  const saved=await library.detail({binding,ref});
  const renamed=await library.update({binding,ref,version:saved.version,
    draft:{...saved.draft!,body:custom.replace("name: check","name: local")}});
  expect((await scan())[0].library).toMatchObject({id:first.id,state:"diff"});
  const {token}=await library.impact({binding,ref,version:renamed.version});
  await library.remove({binding,token,confirmed:true});
  const second=await projects.store(select((await scan())[0]));
  expect(second.library?.id).not.toBe(first.id);
  expect(second.library?.state).toBe("in");
});

it("PROJ-09 模糊重名只允许浏览，不允许覆盖不同目录下的同名资源",async()=>{
  const {projects,library,workspace,binding,scan,select}=await setup();
  for (const folder of ["a","b"]) {
    await library.createFolder({binding,type:"skill",parent:"",name:folder});
    const draft={type:"skill" as const,id:crypto.randomUUID(),title:"check",folder,body:"",private:true,
      skill:{scenario:"检查",steps:["核对"],inputs:"",result:"",example:""}};
    const {id,version}=await workspace.save({binding,draft});
    await workspace.archive({binding,id,version});
  }
  const [row] = await scan();
  expect((await projects.original(select(row))).draft.body).toBe(custom);
  await expect(projects.store(select(row))).rejects.toThrow(/多个同名/);
});

it("PROJ-09 标准 Skill 和安装副本的附件按原相对名核对，新增、缺少文件都能对照",async()=>{
  const fields = {scenario:"归档",inputs:"",result:"",steps:["核对"],example:""};
  const {repo,projects,binding,scan,select}=await setup({[entry]:skillEntry("check",fields,["refs/about.md"])});
  const saved=(await projects.store(select((await scan())[0]))).library!;
  expect((await scan())[0].library?.state).toBe("in");
  const target=await tempDir();
  const {id:projectId}=await projects.bind({ticket:(await projects.select(target)).ticket,name:"另一个项目"});
  const plan=await core.install.plan({projectId,binding,ref:{type:"skill",id:saved.id},client:"codex"});
  await core.install.confirm({ticket:plan.ticket,confirmed:true});
  await writeFiles(target,{".agents/skills/other/SKILL.md":"# 其他说明"});
  const copies=await projects.scan({projectId});
  expect(copies.find(item=>item.title==="check")?.library?.state).toBe("in");
  expect(copies.find(item=>item.title==="other")?.library).toBeUndefined();
  await writeFiles(repo,{".agents/skills/check/more.md":"多一个"});
  const [more]=await scan();
  expect(more.library?.state).toBe("diff");
  expect(await projects.compare(select(more))).toContainEqual(expect.objectContaining({path:"more.md"}));
  await unlink(path.join(repo,".agents/skills/check/more.md"));
  await unlink(path.join(repo,".agents/skills/check/refs/about.md"));
  const [less]=await scan();
  expect(less.library?.state).toBe("diff");
  expect(await projects.compare(select(less))).toContainEqual(expect.objectContaining({path:"refs/about.md"}));
});

it("PROJ-09 更新已安装的 Agent 只回写投影字段，保留示例、附件和权限",async()=>{
  const {projects,workspace,library,binding}=await setup();
  const draft={type:"agent" as const,id:crypto.randomUUID(),title:"code-review",folder:"",body:"",private:true,
    skill:{scenario:"",steps:[],inputs:"",result:"",example:""},
    agent:{role:"核对",instructions:"逐项核实",permissions:["read" as const],dependencies:[],example:"请检查本次修改"}};
  const {id,version}=await workspace.save({binding,draft,attachment:{path:"refs.md",purpose:"参考",base64:"YWJj"}});
  await workspace.archive({binding,id,version});
  const repo=await tempDir();
  const {id:projectId}=await projects.bind({ticket:(await projects.select(repo)).ticket,name:"另一项目"});
  const ref = {type:"agent" as const,id};
  const plan = await core.install.plan({projectId,binding,ref,client:"claude"});
  await core.install.confirm({ticket:plan.ticket,confirmed:true});
  const file=path.join(repo,plan.paths[0]);
  await writeFile(file,await readFile(file,"utf8")+"\n补充校验\n");
  const [row]=await projects.scan({projectId});
  expect(row.library?.state).toBe("diff");
  const key={projectId,id:row.id,version:row.version};
  await projects.compare(key);
  await projects.store({...key,confirmVersion:row.library!.version});
  const saved=await library.detail({binding,ref});
  expect(saved.draft?.agent).toMatchObject({...draft.agent,instructions:expect.stringContaining("补充校验")});
  expect(saved.fileNames).toContain("refs.md");
  expect((await projects.scan({projectId}))[0].library?.state).toBe("in");
});

it("PROJ-09 中文信息随私有收录提交，不修改项目或公开正文，不允许借更新改名",async()=>{
  const {projects,scan,select,repo,binding,library}=await setup();
  const row=(await scan())[0];
  const abilityInfo={title:"版本核对",description:"核实服务器版本。"};
  const request={...select(row),abilityInfo};
  const saved=await projects.store(request);
  const detail=await library.detail({binding,ref:{type:"skill",id:saved.library!.id}});
  expect(detail.abilityInfo).toEqual(abilityInfo);
  expect(detail.private).toBe(true);
  expect(detail.title).toBe("check");
  expect(await readFile(path.join(repo,entry),"utf8")).toBe(custom);
  await expect(projects.store({...request,abilityInfo:{...abilityInfo,title:"另一个"}})).rejects.toThrow();
  expect(projectInputs["projects.store"].safeParse({...request,abilityInfo:{...abilityInfo,title:" "}}).success).toBe(false);
});

it("PROJ-09 概括只发送所选入口，外部修改、中途重扫及已入库时不使用过期建议",async()=>{
  const {repo,projects,projectModel,scan,select}=await setup();
  const key=select((await scan())[0]);
  const info={title:"核对版本",description:"查验当前版本号。"};
  projectModel.mockResolvedValue(JSON.stringify(info));
  expect(await projects.summarize(key)).toEqual(info);
  const prompt=projectModel.mock.calls[0][0].prompt;
  expect(prompt).toContain("项目内说明");
  expect(prompt).not.toContain("配套说明");
  expect(prompt).not.toContain(repo);
  projectModel.mockImplementationOnce(async()=>{await scan();return JSON.stringify(info);});
  await expect(projects.summarize(key)).rejects.toThrow(/失效/);
  projectModel.mockImplementationOnce(async()=>{await writeFile(path.join(repo,entry),custom+"改动");return JSON.stringify(info);});
  await expect(projects.summarize(key)).rejects.toThrow(/变化/);
  const next=select((await scan())[0]);
  await projects.store(next);
  await expect(projects.summarize(next)).rejects.toThrow(/未收录/);
  expect(projectModel).toHaveBeenCalledTimes(3);
});
