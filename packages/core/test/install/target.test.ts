import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { inspectTarget, writeTargets, statusOf, targetPath } from "../../src/install/target.ts";
import { sha256Hex } from "../../src/util/hash.ts";

let root: string;
const entry = ".agents/skills/sb-test/SKILL.md";
const script = ".agents/skills/sb-test/bin/test.js";
const parts = [entry,script].map(file => ({ path:file, bytes:Buffer.from(file) }));
const receipts = parts.map(item => ({ path:item.path,digest:sha256Hex(item.bytes),size:item.bytes.length }));
const target = (key:string) => path.join(root,key);

beforeEach(() => { root = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(),"install-target-"))); });
afterEach(() => fs.rmSync(root,{ recursive:true,force:true }));

it("PROJ-05 限定两类专用目录和包内路径。重名、目录异写或父子冲突整包拒绝", async () => {
  for (const key of [entry,script,".codex/agents/test.toml",".claude/agents/test.md",".claude/skills/test/SKILL.md"]) {
    expect(targetPath(key)).toBe(true);
  }
  for (const key of ["../code",".agents/skills/a/../b",".agents/skills/a/.git/config",".codex/agents/a.md",
    ".claude/agents/a.toml",".claude/agents/a/b.md",".agents/skills/a/COM1",".codex/agents/-a.toml",".claude/skills/a//x"]) {
    expect(targetPath(key)).toBe(false);
    await expect(inspectTarget(root,[key])).rejects.toThrow();
  }
  for (const other of [entry,entry.toLowerCase(),entry+"/x",script.replace("/bin/","/Bin/")]) {
    await expect(inspectTarget(root,[entry,script,other])).rejects.toThrow();
  }
  expect(fs.readdirSync(root)).toEqual([]);
});

it("PROJ-05 不接受替换的父目录、已有的包或重解析点，失败时没有计划外文件", async () => {
  fs.mkdirSync(target(".agents/skills"),{recursive:true});
  const before = await inspectTarget(root,[entry,script]);
  fs.renameSync(target(".agents"),target("old"));
  fs.mkdirSync(target(".agents/skills"),{recursive:true});
  await expect(writeTargets(root,parts,before,()=>{})).rejects.toThrow();
  expect(fs.readdirSync(target(".agents/skills"))).toEqual([]);
  fs.mkdirSync(target(".agents/skills/sb-test"));
  await expect(inspectTarget(root,[entry])).rejects.toThrow();
  fs.renameSync(target(".agents"),target("saved"));
  fs.symlinkSync(target("old"),target(".agents"),"junction");
  await expect(inspectTarget(root,[entry])).rejects.toThrow();
  expect(await statusOf(root,receipts)).toBe("unknown");
  expect(fs.readdirSync(target("old/skills"))).toEqual([]);
});

it("PROJ-05 已有大小写变体或执行中目标被替换时，拒绝新增", async () => {
  fs.mkdirSync(target(".AGENTS"));
  await expect(inspectTarget(root,[entry])).rejects.toThrow(/大小写/);
  fs.renameSync(target(".AGENTS"),target("original"));
  fs.mkdirSync(target(".agents"));
  const before = await inspectTarget(root,[entry]);
  const replace = () => {
    if (fs.existsSync(target("old"))) return;
    fs.renameSync(target(".agents"),target("old"));
    fs.mkdirSync(target(".agents"));
  };
  await expect(writeTargets(root,parts.slice(0,1),before,replace)).rejects.toThrow(/变化/);
  expect(fs.readdirSync(target(".agents"))).toEqual([]);
});

it("PROJ-05 逐项排他新建，核对已装、修改、缺失与硬链接", async () => {
  const before = await inspectTarget(root,[entry,script]);
  expect(await statusOf(root,receipts)).toBe("missing");
  await writeTargets(root,parts,before,()=>{});
  expect(await statusOf(root,receipts)).toBe("installed");
  await expect(writeTargets(root,parts,before,()=>{})).rejects.toThrow();
  fs.writeFileSync(target(script),"x".repeat(script.length));
  expect(await statusOf(root,receipts)).toBe("modified");
  fs.writeFileSync(target(script),"改动");
  expect(await statusOf(root,receipts)).toBe("modified");
  fs.linkSync(target(entry),target("linked"));
  expect(await statusOf(root,receipts)).toBe("unknown");
  expect(fs.readFileSync(target(entry),"utf8")).toBe(entry);
});

it.each([false,true])("PROJ-05 失败只清理自己新增且未被改动的文件，外部改动 %s", async modified => {
  fs.mkdirSync(target(".agents"));
  const before = await inspectTarget(root,[entry,script]);
  const stop = () => {
    if (!fs.existsSync(target(entry))) return;
    if (modified) fs.writeFileSync(target(entry),"用户编辑");
    throw new Error("停止");
  };
  await expect(writeTargets(root,parts,before,stop)).rejects.toThrow("停止");
  expect(fs.existsSync(target(script))).toBe(false);
  if (modified) expect(fs.readFileSync(target(entry),"utf8")).toBe("用户编辑");
  else expect(fs.readdirSync(target(".agents"))).toEqual([]);
});

it("PROJ-05 单端旧回执不能授权写入另一端已有的同名目录",async()=>{
  const second=entry.replace(".agents/",".claude/");
  fs.mkdirSync(path.dirname(target(second)),{recursive:true});
  await expect(inspectTarget(root,[second],[entry])).rejects.toThrow(/同名技能目录/);
  await expect(inspectTarget(root,[second],[second])).resolves.toBeDefined();
  expect(fs.readdirSync(path.dirname(target(second)))).toEqual([]);
});
