import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkDesktopExclusions, documents, review, verifyResources } from "./check-site.mjs";

test("MEM-06 memory-boundaries 越界样本必须被依赖检查拒绝",async()=>{
  const project=path.resolve(import.meta.dirname,"..");
  // Windows 的临时目录可能含 #，解析器会把它看成模块地址片段。
  const scratch=path.join(project,".local");
  await mkdir(scratch,{recursive:true});
  const root=await mkdtemp(path.join(scratch,"sb-boundaries-"));
  const samples={
    "memory/domain/model.ts":'import "node:fs";',
    "memory/infrastructure/store.ts":"export {};",
    "memory/application/scan.ts":'import "../infrastructure/store.ts";',
    "memory/index.ts":'import "../install/service.ts";',
    "install/service.ts":"export {};",
    "site/inputs.ts":'import "../memory/index.ts";',
    "ai/service.ts":'import "../memory/infrastructure/store.ts";',
    "context.ts":'import "./memory/index.ts";',
  };
  try {
    for(const [file,body] of Object.entries(samples)){
      const name=path.join(root,"packages/core/src",file);
      await mkdir(path.dirname(name),{recursive:true});
      await writeFile(name,body);
    }
    const result=spawnSync(process.execPath,[
      path.join(project,"node_modules/dependency-cruiser/bin/dependency-cruiser.mjs"),
      "packages","--config",path.join(project,".dependency-cruiser.cjs"),"--output-type","json",
    ],{cwd:root,encoding:"utf8"});
    assert.ok(result.stdout,result.stderr);
    const {violations}=JSON.parse(result.stdout).summary;
    const rules=violations.filter(v=>v.rule.severity==="error").map(v=>v.rule.name);
    assert.deepEqual(new Set(rules),new Set([
      "memory-public-entry","memory-domain-pure","memory-application-ports","memory-private","memory-no-actions",
    ]));
    assert.ok(!violations.some(v=>v.from.endsWith("/context.ts")));
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});

test("WEB-01 安装包没有主题，不能用源码目录冒充", async () => {
  await assert.rejects(verifyResources(import.meta.dirname), /site/);
});

test("PROJ-03 AI-02 MCP-03 PROJ-05 RUN-02 缺少任一桌面标记的站点反例都不能算同步完成", () => {
  const sample = "PRIVATE_PROJECT_NAME PRIVATE_EVIDENCE PRIVATE_DIALOG PRIVATE_RECEIPT PRIVATE_MCP_KEY PRIVATE_CAPTURE "
    + "PRIVATE_INSTALLATION PRIVATE_RUN_ARGS PRIVATE_RUN_LOG PRIVATE_RUN_OUTPUT PRIVATE_SCRIPT_BYTES PRIVATE_PROJECT_ASSET PRIVATE_PROJECT_ENTRY PRIVATE_MEMORY_TEXT PRIVATE_MEMORY_REVIEW PRIVATE_MEMORY_USE";
  checkDesktopExclusions(sample);
  for (const value of sample.split(" ")) assert.throws(() => checkDesktopExclusions(sample.replace(value,"")));
});

test("WEB-01 交付编号、双端用例和阶段必须互相覆盖", () => {
  const docs = documents();
  const result = review(docs);
  assert.ok(result.stage.has("article"));
  for (const key of ["inbox", "skill", "visibility", "bookmarks", "tool", "agent", "workflow", "search", "relations", "lifecycle", "local"]) {
    assert.ok(result.stage.has(key), key);
  }
  assert.ok(result.stage.has("projects"));
  assert.ok(result.stage.has("clients"));
  assert.ok(result.stage.has("abilities"));
  assert.ok(result.stage.has("memory"));
  assert.ok(result.stage.has("execution"));
  assert.ok(result.stage.has("delivery"));
  assert.deepEqual(result.stage,new Set(result.keys));
  const check = (key, change) => assert.throws(() => review({ ...docs, [key]: change(docs[key]) }));
  check("matrix", text => text.replace("| home |", "| shell |"));
  check("matrix", text => text.replace("| home | WS-05", "| home | WS-02"));
  check("matrix", text => text.replace("| 用例键 |", "| 标题 |"));
  check("architecture", text => text.replace("| WS-01、WS-06 |", "| WS-06 |"));
  check("product", text => text.replace("| WS-01 |", "| WS-99 |"));
  check("rollout", text => text.replace("CFG-01～03", "CFG-01～02"));
  check("legacy", text => text.replace("| K-1 内容仓库 |", "| K-2 内容仓库 |"));
  check("legacy", text => text.replace("| 1　数据源 |", "| 数据源 |"));
});

test("MCP-01 新功能必须登记接入决定和理由，漏项、重复或缺理由都不通过",()=>{
  const docs=documents();
  const entry=docs.engineering.match(/^\| CAP-01 [^\n]+/m)?.[0];
  assert.ok(entry);
  for(const value of ["",entry+"\n"+entry,"| CAP-01 | 仅桌面 |  |"]) {
    assert.throws(()=>review({...docs,engineering:docs.engineering.replace(entry,value)}),/MCP/);
  }
});
