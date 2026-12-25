import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { checkGraph, importsOf } from "./check-boundaries.mjs";

test("WS-01 不同文件绕成的跨域环也会失败", () => {
  const graph = [["runs/a.ts","projects/index.ts"],["projects/b.ts","runs/index.ts"]];
  assert.throws(() => checkGraph(graph), /projects.*runs|runs.*projects/);
  assert.doesNotThrow(() => checkGraph([["runs/a.ts","runs/b.ts"]]));
});

test("HIST-01 资料内部快照不能依赖恢复命令", () => {
  assert.throws(() => checkGraph([
    ["library/history/a.ts","library/application/save.ts"],
    ["library/application/update.ts","library/history/diff.ts"],
  ]), /history/);
});

test("PROJ-09 类型、动态导入与再导出同样受检", () => {
  const refs = importsOf("projects/service.ts", [
    'import type { X } from "../install/records.ts";',
    'export { y } from "../library/catalog/packages.ts";',
    'const fn = () => import("../runs/execute.ts");',
    'type T = import("../library/domain/rules.ts").T;',
  ].join("\n"));
  assert.deepEqual(refs.map(pair=>pair[1]),[
    "install/records.ts","library/catalog/packages.ts","runs/execute.ts","library/domain/rules.ts",
  ]);
});

test("WS-01 跨模块只能通过声明的入口，宿主装配与废弃路径不能成为旁路", () => {
  for (const edge of [
    ["capabilities/service.ts","runs/service.ts"],
    ["projects/read.ts","capabilities/infrastructure/store.ts"],
    ["projects/read.ts","library/application/changes.ts"],
    ["library/project.ts","composition/assistant.ts"],
    ["ai/service.ts","workspace/access.ts"],
    ["ai/service.ts","vault/backup.ts"],
    ["util/shortcut.ts","install/records.ts"],
    ["runs/service.ts","index.ts"],
    ["projects/read.ts","inbox/packages.ts"],
    ["workspace/read.ts","newmodule/secret.ts"],
  ]) assert.throws(() => checkGraph([edge]), /未登记|越界/);
  checkGraph([["projects/read.ts","library/project.ts"],["install/source.ts","library/installation.ts"]]);
});

test("WS-01 不允许用计算路径或自引用绕开模块依赖检查", () => {
  for (const content of [
    'const x = import("../" + name);',
    'const y = require(parts.join("/"));',
    'export {createCore} from "@sololog/core";',
    'import "/packages/core/src/library/private.ts";',
  ]) assert.throws(() => importsOf("projects/x.ts",content), /模块路径/);
});

test("PROJ-09 PUB-02 在真实工程规则下拒绝穿透、领域 I/O 和交付串用", async t => {
  const project = path.resolve(import.meta.dirname,"..");
  const scratch = path.join(project,".local");
  await mkdir(scratch,{recursive:true});
  const root = await mkdtemp(path.join(scratch,"sb-contracts-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const cases = [
    ["projects/type.ts","install/records.ts","projects-isolated"],
    ["workspace/notes.ts","vault/docs.ts","workspace-no-article-writer"],
    ["runs/step.ts","library/application/changes.ts","runs-ports-only"],
    ["library/history/log.ts","library/application/restore.ts","history-read-only"],
    ["library/domain/entity.ts","node:fs","business-domain-pure"],
    ["runs/application/runner.ts","runs/infrastructure/receipts.ts","application-ports"],
    ["site/output.ts","library/authorized.ts","site-public-input"],
    ["publish/send.ts","upload/service.ts","publish-no-upload"],
    ["upload/sync.ts","publish/service.ts","upload-separate"],
    ["upload/review.ts","memory/index.ts","memory-private"],
    ["upload/service.ts","vault/backup.ts","backup-storage-only"],
    ["composition/delivery.ts","vault/backup.ts"],
    ["ai/service.ts","memory/index.ts","memory-private"],
    ["projects/service.ts","memory/index.ts","memory-private"],
    ["index/query.ts","library/catalog/packages.ts","search-projection-only"],
    ["git/git.ts","publish/service.ts","git-primitives"],
    ["projects/ok.ts","library/project.ts"],
    ["install/ok.ts","library/installation.ts"],
    ["site/ok.ts","contract/resources.ts"],
  ];
  const samples = new Map();
  for (const [from,to] of cases) {
    const builtin = to.startsWith("node:");
    const spec = builtin ? to : path.posix.relative(path.posix.dirname(from),to);
    if (!builtin) samples.set(to,"export type X = string;");
    samples.set(from,from==="projects/type.ts"
      ? 'import type { X } from "' + spec + '"; export type Y = X;'
      : 'import "' + spec + '";');
  }
  for (const [file,contents] of samples) {
    const name = path.join(root,"packages/core/src",file);
    await mkdir(path.dirname(name),{recursive:true});
    await writeFile(name,contents);
  }
  const app = path.join(root,"packages/app/src/main");
  await mkdir(app,{recursive:true});
  await writeFile(path.join(app,"bad.ts"),'import "../../../core/src/install/records.ts";');
  const result = spawnSync(process.execPath,[
    path.join(project,"node_modules/dependency-cruiser/bin/dependency-cruiser.mjs"),
    "packages","--config",path.join(project,".dependency-cruiser.cjs"),"--output-type","json",
  ],{cwd:root,encoding:"utf8"});
  assert.ok(result.stdout,result.stderr);
  const {violations} = JSON.parse(result.stdout).summary;
  assert.ok(violations.some(v=>v.from.endsWith("main/bad.ts") && v.rule.name==="host-public-exports"));
  for (const [from,,expected] of cases) {
    const names = violations.filter(v=>v.from.endsWith("/"+from) && v.rule.severity==="error").map(v=>v.rule.name);
    if (expected) assert.ok(names.includes(expected),from+" 应触发 "+expected+"，实际 "+names);
    else assert.deepEqual(names,[],from);
  }
});
