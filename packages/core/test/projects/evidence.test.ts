import { link, lstat, mkdir, mkdtemp, open, realpath, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsSchema } from "../../src/contract/settings.ts";
import { gather, verifiedBytes } from "../../src/projects/evidence.ts";
import { parsePreviews } from "../../src/projects/preview.ts";
import { projectRegistry, type Registered } from "../../src/settings/projects.ts";
import { sha256Hex } from "../../src/util/hash.ts";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {...fs,open:vi.fn(fs.open),realpath:vi.fn(fs.realpath)};
});

let root:string;
let project:Registered;
beforeEach(async()=>{
  root = await realpath(await mkdtemp(path.join(tmpdir(),"project-evidence-")));
  project = {root,id:"a",name:"demo",identity:"",grants:[]};
});
afterEach(async()=>{
  vi.resetAllMocks();
  await rm(root,{recursive:true,force:true});
});

it("复验目录项、真实路径和已打开句柄，交替替换也拒绝",async()=>{
  const {open:realOpen} = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const file=path.join(root,"start.sh");
  const replacement=path.join(root,"elsewhere.sh");
  const text="echo 1";
  await writeFile(file,text);
  await writeFile(replacement,text);
  const source = (await gather(project,"start.sh",[]))[0]!;
  // 另一文件恰好有同样内容，摘要无法识别这次目录项调换。
  vi.mocked(open).mockImplementationOnce(()=>realOpen(replacement,"r"));
  await expect(verifiedBytes(root,source)).rejects.toThrow(/变化/);
  vi.mocked(realpath).mockResolvedValueOnce(replacement);
  await expect(verifiedBytes(root,source)).rejects.toThrow(/变化/);
  vi.mocked(realpath).mockResolvedValueOnce(file).mockResolvedValueOnce(replacement);
  await expect(verifiedBytes(root,source)).rejects.toThrow(/变化/);
  await link(file,path.join(root,"alias.sh"));
  vi.mocked(open).mockClear();
  await expect(verifiedBytes(root,source)).rejects.toThrow(/变化/);
  expect(open).not.toHaveBeenCalled();
});

it("提到多个文件时优先命中核心词的位置，追问仅从同项目恢复材料",async()=>{
  await writeFile(path.join(root,"a.py"),Array.from({length:9},(_,i)=>String(i)).join("\n"));
  await writeFile(path.join(root,"b.py"),"rarephrase");
  const files=await gather(project,"a.py b.py rarephrase",[]);
  expect(files.map(row=>row.path)).toEqual(["b.py","a.py"]);
  expect(files[1]?.end).toBe(5);
  const prior=[files[0]!,{...files[1]!,project:"other"}];
  expect((await gather(project,"改成 Agent",prior)).map(row=>row.path)).toEqual(["b.py"]);
});

it("避免把超过片段保护下限的原文夹在正文中存入",async()=>{
  const excerpt="1234567890".repeat(3);
  const evidence={id:"E1",project:"demo",path:"note.md",version:sha256Hex(excerpt),line:1,end:1,excerpt,toolFile:false};
  const article={type:"article",title:"记事",body:"发现"+excerpt,judgment:"来自笔记",sources:["E1"]};
  expect(()=>parsePreviews(JSON.stringify({message:"完成",previews:[article]}),[evidence])).toThrow(/依据/);
});

it("目录身份保留文件系统提供的纳秒级出生时间",async()=>{
  const dataDir=path.join(root,"data");
  const folder=path.join(root,"code");
  await mkdir(folder);
  const info=await lstat(folder,{bigint:true});
  const registry=projectRegistry(dataDir,()=>settingsSchema.parse({}),async()=>path.join(root,"vault"));
  const {ticket}=await registry.select(folder);
  await registry.bind({ticket,name:"demo"});
  expect(await readFile(path.join(dataDir,"projects.json"),"utf8")).toContain(`${info.dev}:${info.ino}:${info.birthtimeNs}`);
});
