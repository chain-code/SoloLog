import { link, mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readProjectFile, readProjectFiles, scanProject } from "../../src/projects/scan.ts";
import { skillEntry } from "../../src/library/catalog/skill.ts";
import { sha256Hex } from "../../src/util/hash.ts";

let base:string;
let root:string;
beforeEach(async()=>{
  base = await realpath(await mkdtemp(path.join(tmpdir(),"project-scan-")));
  root = path.join(base,"project");
  await mkdir(root);
});
afterEach(()=>rm(base,{recursive:true,force:true}));
async function put(name:string,text:string|Buffer) {
  const file = path.join(root,name);
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,text);
}

const primary=".harness/check/SKILL.md";
const custom="---\nname: check\ndescription: 核对发布\n---\n\n## 开始\n\n先核对版本。\n";
const wrapper="[完整说明](../../../.harness/check/SKILL.md)";
it("PROJ-07/08 当前项目读原始 Markdown，同一原件的双客户端入口可逐个打开，配套文件按包内位置收录",async()=>{
  await put(primary,custom);
  await put(".harness/check/scripts/start.sh","#!/bin/sh\nexit 0");
  await put(".harness/check/references/usage.md","用法");
  await put(".harness/check/vendor/NOTICE.txt","条款");
  await put(".agents/skills/check/SKILL.md",wrapper);
  await put(".claude/skills/check/SKILL.md",wrapper);
  const found=await scanProject(root);
  expect(found).toHaveLength(1);
  const item=found[0];
  expect(item).toMatchObject({id:primary,title:"check",type:"skill",subproject:"",description:"核对发布",
    draft:{private:true,body:custom,skill:{scenario:"核对发布"}}});
  expect(item.client).toContain("Codex");
  expect(item.client).toContain("Claude Code");
  expect(item.files.map(f=>f.purpose)).toEqual(["入口","配套文件","配套文件","配套文件"]);
  expect(item.entries.map(e=>e.purpose)).toEqual(["Codex 入口","Claude Code 入口"]);
  expect(item.entries.map(e=>e.path).sort()).toEqual([".agents/skills/check/SKILL.md",".claude/skills/check/SKILL.md"]);
  expect((await readProjectFile(root,item,item.entries[0].path)).toString()).toBe(wrapper);
  expect((await readProjectFile(root,item,"scripts/start.sh")).toString()).toContain("#!/bin/sh");
  const files=await readProjectFiles(root,item);
  expect([...files.keys()].sort()).toEqual(["SKILL.md","references/usage.md","scripts/start.sh","vendor/NOTICE.txt"]);
  expect(files.get("SKILL.md")?.toString()).toBe(custom);
  expect((await scanProject(root))[0].version).toBe(item.version);
  expect(JSON.stringify(found)).not.toContain(base);
});

it("PROJ-07 标准技能沿用解析，仅查一级子项目的 Skills，重名的不同原件不合并",async()=>{
  const skill={scenario:"发布",inputs:"环境",result:"差异",steps:["核对版本"],example:"v1"};
  await put("skills/check/SKILL.md",skillEntry("check",skill,[]));
  await put(".claude/skills/check/SKILL.md",custom);
  await put("dev/.agents/skills/check/SKILL.md",custom);
  await put("dev/more/skills/check/SKILL.md",custom);
  await put("dev/tools/other.sh","echo hi");
  const found=await scanProject(root);
  expect(found).toHaveLength(3);
  expect(found.find(row=>row.id.startsWith("skills/"))?.draft).toMatchObject({skill,body:""});
  expect(found.map(row=>row.subproject).sort()).toEqual(["","","dev"]);
});

it("PROJ-07 两个客户端装有相同技能时保留来源，普通 Markdown 和另一个技能的引用仍独立可读",async()=>{
  await put(".agents/skills/check/SKILL.md",custom);
  await put(".claude/skills/check/SKILL.md",custom);
  await put(".claude/skills/another/SKILL.md","# 另一份说明\n\n[参考](../check/SKILL.md)");
  await put("skills/third/SKILL.md","# 另一份说明\n\n[参考](../check/SKILL.md)");
  const found=await scanProject(root);
  expect(found.map(f=>f.title).sort()).toEqual(["another","check","third"]);
  const item=found.find(f=>f.title==="check")!;
  expect(item.client).toBe("Codex · Claude Code");
  expect(item.entries).toHaveLength(1);
  await put(".claude/skills/check/SKILL.md","新内容");
  await expect(readProjectFiles(root,item)).rejects.toMatchObject({code:"conflict"});
});

it("PROJ-07 只有相同内容的客户端入口才合并，普通目录下独立的同名包不随之隐藏",async()=>{
  await put(primary,custom);
  await put("skills/check/SKILL.md",custom);
  await put(".claude/skills/check/SKILL.md",wrapper);
  await put(".claude/skills/check/scripts/status.sh","echo status");
  expect((await scanProject(root)).map(r=>r.id)).toEqual([primary,"skills/check/SKILL.md",".claude/skills/check/SKILL.md"]);
});

it("PROJ-08 纯正文角色无需文件头，工作流未指定执行者按人工步骤展示",async()=>{
  await put(".claude/agents/note.md","阅读内容");
  await put(".claude/agents/check.md","---\nname: ''\ndescription: ''\n---\n核对内容");
  await put("workflows/flow.yml","goal: 归档\ninput: 报告\nsteps:\n  - {executor: '', action: 核实, output: 结论}");
  const items=await scanProject(root);
  expect(items.map(r=>r.title)).toEqual(["check","note","flow"]);
  expect(items[0].draft.agent).toMatchObject({role:"check",instructions:"核对内容"});
  expect(items[1].draft.agent?.instructions).toBe("阅读内容");
  expect(items[2].executors).toEqual([""]);
});

it("PROJ-08 匹配到多个同名项时不指向任一原件，保留源文件中声明的权限及人工交接",async()=>{
  await put("skills/first/SKILL.md",custom);
  await put(".harness/check/SKILL.md",custom+"另一份");
  await put(".claude/agents/editor.md","---\ntools: [Write, Bash, WebFetch]\nskills: [check]\n---\n请编辑");
  await put("workflows/site.json",JSON.stringify({title:"发布",goal:"检查",input:"文档",steps:[
    {action:"一",output:"内容"},{executor:"check",action:"二",output:"摘要"},
    {executor:"editor",action:"三",output:"正文"},{executor:"editor",action:"四",output:"完成"},
  ]}));
  const items=await scanProject(root);
  const editor=items.find(i=>i.type==="agent")!;
  const workflow=items.find(i=>i.type==="workflow")!;
  expect(editor.draft.agent).toMatchObject({role:"editor",permissions:["write","network","execute"],dependencies:[]});
  expect(workflow.title).toBe("发布");
  expect(workflow.related.map(r=>r.title)).toEqual(["editor"]);
  expect(workflow.executors).toEqual(["","check","editor","editor"]);
  expect(workflow.draft.workflow?.steps[1].executor).toBeNull();
});

it("PROJ-07/08 角色、工作流和脚本复用字段，只关联声明过且唯一的同一项目资源，反向可读",async()=>{
  await put(primary,custom);
  await put(".claude/agents/review.md","---\nname: reviewer\ndescription: 核对代码\ntools: Read, Grep, Glob\nskills: [check]\n---\n完整的指令\n");
  await put(".codex/agents/checker.toml",'description="读文档"\nsandbox_mode="read-only"\ndeveloper_instructions="检查文档"');
  await put("workflows/start.yaml","name: 检查\ngoal: 发布前检查\ninput: 服务\nsteps:\n  - {executor: reviewer, action: 核查, output: 清单}\n  - {executor: 人工确认, action: 收尾, output: 结果}\n  - {executor: 外部服务, action: 通知, output: 回执}");
  await put("tools/pack.sh","echo test");
  await put("tools/helpers.py","def helper(): return 1");
  const found=await scanProject(root);
  expect(found).toHaveLength(5);
  const role=found.find(row=>row.title==="reviewer")!;
  const skill=found.find(row=>row.title==="check")!;
  const flow=found.find(row=>row.type==="workflow")!;
  expect(role.draft.agent).toMatchObject({role:"核对代码",permissions:["read"],instructions:"完整的指令",dependencies:[{type:"skill",id:skill.draft.id}]});
  expect(found.find(row=>row.title==="checker")?.draft.agent).toMatchObject({role:"读文档",instructions:"检查文档",permissions:["read"]});
  expect(role.related.map(row=>row.draftId).sort()).toEqual([skill.draft.id,flow.draft.id].sort());
  expect(flow.draft.workflow?.steps.map(s=>s.executor)).toEqual([{type:"agent",id:role.draft.id},null,null]);
  expect(flow.executors).toEqual(["reviewer","","外部服务"]);
  const tool=found.find(row=>row.type==="tool")!;
  expect(tool.files.map(row=>row.path)).toEqual(["pack.sh"]);
  expect(tool.draft.tool).toMatchObject({kind:"file",platform:"sh",purpose:"pack 脚本"});
});

it("PROJ-08 二进制保留同名依赖，复核摘要与包清单，拒绝越界、删除和内容变化",async()=>{
  const data=Buffer.from([1,2,0,4]);
  await put("tools/7z.exe",data);
  await put("tools/7z.dll",data);
  await put("tools/other.dll",data);
  const [item]=await scanProject(root);
  expect(item.files.map(f=>f.path)).toEqual(["7z.exe","7z.dll"]);
  expect(item.files[1]).toMatchObject({size:data.length,digest:sha256Hex(data)});
  await expect(readProjectFile(root,item,"../tools/other.dll")).rejects.toMatchObject({code:"bad_request"});
  await expect(readProjectFile(root,item,"other.dll")).rejects.toMatchObject({code:"bad_request"});
  await put("tools/7z.exe",Buffer.from([1,2,0,5]));
  await expect(readProjectFile(root,item,"7z.exe")).rejects.toMatchObject({code:"conflict"});
  await expect(readProjectFiles(root,item)).rejects.toMatchObject({code:"conflict"});
  await put("tools/7z.exe",data);
  await rm(path.join(root,"tools/7z.dll"));
  await expect(readProjectFiles(root,item)).rejects.toMatchObject({code:"conflict"});
});

it("PROJ-07 允许限额内文本和较大的程序，跳过超限原件",async()=>{
  await put("tools/pack.sh","echo test\n".padEnd(262_144));
  await put("tools/huge.sh","echo test\n".padEnd(262_145));
  await put("tools/pack.exe",Buffer.alloc(262_145));
  await put("tools/huge.exe","MZ");
  await truncate(path.join(root,"tools/huge.exe"),20_971_521);
  expect((await scanProject(root)).map(item=>item.id)).toEqual(["tools/pack.exe","tools/pack.sh"]);
});

it("PROJ-08、09 超限配套文件不影响阅读，但不能存成残缺包，提示文件名及限额",async()=>{
  await put(primary,custom);
  await put(".harness/check/scripts/full.py","x".repeat(262_145));
  await put(".harness/check/references/notes.md","可读说明");
  await put("tools/demo.exe","program");
  await put("tools/demo.dll","dependency");
  await truncate(path.join(root,"tools/demo.dll"),20_971_521);
  const [skill,tool]=await scanProject(root);
  expect((await readProjectFile(root,skill,"SKILL.md")).toString()).toBe(custom);
  expect((await readProjectFile(root,skill,"references/notes.md")).toString()).toBe("可读说明");
  await expect(readProjectFiles(root,skill)).rejects.toThrow(/check\/scripts\/full\.py.*256 KiB/);
  await expect(readProjectFiles(root,tool)).rejects.toThrow(/tools\/demo\.dll.*20 MiB/);
  await put(".harness/check/references/notes.md","x".repeat(262_145));
  await expect(readProjectFile(root,skill,"references/notes.md")).rejects.toMatchObject({code:"conflict"});
});

it("PROJ-07、09 二进制中的字符串不会误判为明文配置，文本附件中的明确凭据不收录",async()=>{
  const data=Buffer.from("MZ\0token=example-value");
  await put("tools/compress.exe",data);
  await put("tools/compress.dll",data);
  await put(primary,custom);
  await put(".harness/check/config.toml","token=example-value");
  await put(".harness/check/config.bin","token=example-value");
  const [skill,tool]=await scanProject(root);
  expect(tool?.files.map(f=>f.path)).toEqual(["compress.exe","compress.dll"]);
  expect((await readProjectFiles(root,tool)).get("compress.dll")).toEqual(data);
  expect([...(await readProjectFiles(root,skill)).keys()]).toEqual(["SKILL.md"]);
});

it("PROJ-07/08 跳过隐藏配置、凭据、缓存、链接、不可识别定义，清单改变或原件被替换则拒绝",async()=>{
  await put(primary,custom);
  for (const file of [".venv/wheel.py","__pycache__/temp.py","node_modules/mod.js",".env","credentials.json","private.key","sub/.git/config"]) {
    await put(".harness/check/"+file,"sensitive");
  }
  await put(".harness/check/config.yaml","password: secret-key");
  await put("node_modules/skills/a/SKILL.md",custom);
  await put("tools/key.sh","token=hiddenvalue");
  await put(".codex/agents/broken.toml","[foo");
  await put("workflows/unknown.yaml","steps: []");
  await put("skills/no-text/SKILL.md",Buffer.from([0,2,0]));
  await put("skills/invalid/SKILL.md",Buffer.from([0xff]));
  await put("../outside/SKILL.md",custom);
  await symlink(path.join(base,"outside"),path.join(root,".harness/link"),"junction");
  await link(path.join(base,"outside/SKILL.md"),path.join(root,".harness/check/hard.md"));
  const result=await scanProject(root);
  expect(result).toHaveLength(1);
  const item=result[0];
  expect(item.files.map(f=>f.path)).toEqual(["SKILL.md"]);
  await put(".harness/check/new.md","新增");
  await expect(readProjectFiles(root,item)).rejects.toMatchObject({code:"conflict"});
  await rm(path.join(root,primary));
  await expect(readProjectFiles(root,item)).rejects.toMatchObject({code:"conflict"});
  await link(path.join(base,"outside/SKILL.md"),path.join(root,primary));
  await expect(readProjectFile(root,item,"SKILL.md")).rejects.toMatchObject({code:"conflict"});
});

it("PROJ-07 两端附带各自的 YAML 时按共用正文合并，保留配置且不跨项目",async()=>{
  await put(primary,custom);
  for(const [dir,file] of [[".agents","openai"],[".claude","claude"]]){
    await put(dir+"/skills/check/SKILL.md",wrapper);
    await put(dir+"/skills/check/agents/"+file+".yaml","name: "+file);
  }
  await put("other/.harness/check/SKILL.md",custom);
  const rows=await scanProject(root);
  expect(rows).toHaveLength(2);
  expect(rows[0].client).toBe("Codex · Claude Code");
  expect(rows[0].entries).toHaveLength(4);
  const key=".claude/skills/check/agents/claude.yaml";
  expect((await readProjectFile(root,rows[0],key)).toString()).toBe("name: claude");
  expect(rows[1].subproject).toBe("other");
});
