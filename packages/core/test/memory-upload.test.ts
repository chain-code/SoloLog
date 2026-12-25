import { link, mkdir, readFile, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { backupStorage } from "../src/composition/delivery.ts";
import { requireLegacyDelivery } from "../src/git/isolation.ts";
import { silentLogger } from "../src/logger.ts";
import { sha256Hex } from "../src/util/hash.ts";
import { VaultSession } from "../src/vault/session.ts";
import { upload } from "./git/approved.ts";
import { git, makeRepoPair } from "./gitHelpers.ts";
import { cleanupTempDirs, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function fixture(ignore = "") {
  const {work, remote} = await makeRepoPair({"_index.md":"首页","docs/a.md":"原文",".gitignore":ignore});
  const session = new VaultSession(silentLogger, false, () => {});
  const store = backupStorage((binding,action,exclusive) => {
    const run = () => session.access(work,binding,action);
    return exclusive ? session.enable(work,run) : run();
  }, session.current);
  const binding = session.current();
  const file = path.join(await tempDir(),"export.zip");
  const bytes = "PK\x03\x04\0MEMORY_PRIVATE_ONLY";
  await writeFile(file,bytes);
  const source = {file,size:bytes.length,digest:sha256Hex(bytes),version:"1.4.1",at:new Date().toISOString()};
  return {store,work,remote,session,target:path.join(work,"hindsight.zip"),bytes,request:{binding,expected:null,source}};
}

it("MEM-09 UP-01 导出只写资料仓根目录，上传将记忆包和其他资料一次推到同一分支", async () => {
  const {store,work,remote,bytes,request,target,session} = await fixture();
  const exclusive = vi.spyOn(session,"enable");
  const head = git(remote,"rev-parse","main");
  expect(await store()).toMatchObject({root:work,branch:"main",backup:null});
  expect(exclusive).not.toHaveBeenCalled();
  expect(await store(request)).toMatchObject({backup:{file:target,digest:request.source.digest},state:"changed"});
  expect(exclusive).toHaveBeenCalledOnce();
  expect(await readFile(target,"utf8")).toBe(bytes);
  expect(git(work,"diff","--cached","--name-only")).toBe("");
  expect(git(work,"rev-parse","HEAD")).toBe(head);
  expect(git(remote,"rev-parse","main")).toBe(head);
  await expect(requireLegacyDelivery(work)).rejects.toThrow("记忆包");
  await writeFile(path.join(work,"docs/a.md"),"新资料");
  const result = await upload(work);
  expect(result.status,result.message ?? "").toBe("success");
  expect(JSON.stringify(result)).not.toContain("MEMORY_PRIVATE_ONLY");
  expect(git(remote,"rev-parse","main^")).toBe(head);
  expect(git(remote,"show","main:hindsight.zip")).toBe(bytes);
  expect(git(remote,"show","main:docs/a.md")).toBe("新资料");
  expect((await store()).state).toBe("synced");
  await writeFile(path.join(work,"docs/a.md"),"另一次编辑");
  git(work,"commit","-qam","只提交资料");
  expect((await store()).state).toBe("synced");
  await writeFile(target,"PK another");
  git(work,"commit","-qam","更新包");
  expect((await store()).state).toBe("pending");
  git(work,"branch","--unset-upstream");
  expect((await store()).state).toBe("local");
}, 30000);

it("MEM-09 遵守 Git 忽略规则，已跟踪文件仍可替换，旧摘要不能覆盖新文件", async () => {
  const {store,work,bytes,request,target} = await fixture("*.zip\n");
  expect((await store(request)).state).toBe("ignored");
  expect(git(work,"status","--porcelain")).toBe("");
  await expect(store(request)).rejects.toThrow(/已变化/);
  await writeFile(target,"changed");
  await expect(store({...request,expected:request.source.digest})).rejects.toThrow(/已变化/);
  expect(await readFile(target,"utf8")).toBe("changed");
  git(work,"add","-f","hindsight.zip");
  const replace = {...request,expected:sha256Hex("changed")};
  await expect(store({...replace,source:{...request.source,digest:"0".repeat(64)}})).rejects.toThrow(/校验/);
  expect(await readFile(target,"utf8")).toBe("changed");
  await expect(store({...replace,source:{...request.source,size:0}})).rejects.toThrow(/校验/);
  expect((await store(replace)).state).toBe("changed");
  expect(await readFile(target,"utf8")).toBe(bytes);
  expect((await readdir(work)).filter(name=>name.includes("hindsight"))).toEqual(["hindsight.zip"]);
});

it("MEM-09 拒绝目录、硬链接和过期绑定，切换仓库不落盘", async () => {
  const {store,request,target,session} = await fixture();
  await link(request.source.file,target);
  await expect(store()).rejects.toThrow(/普通文件/);
  await unlink(target);
  session.reset();
  await expect(store(request)).rejects.toThrow(/切换/);
  await mkdir(target);
  await expect(store()).rejects.toThrow(/普通文件/);
});
