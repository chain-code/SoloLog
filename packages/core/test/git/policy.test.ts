import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { UploadReview } from "../../src/contract/jobs.ts";
import { allowedPath, auditObject, checkSize, inspectFile, normalizedLineEndings, type Issues } from "../../src/upload/scope.ts";
import { assertTree, binaryFile, readTree } from "../../src/git/objects.ts";
import { approve } from "../../src/upload/review.ts";
import { credential, safeJobText } from "../../src/jobs/runner.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

it("UP-01 核准令只对本次目标和本次范围有效，公开敏感历史须明确确认", () => {
  const view: UploadReview = {
    repo: "资料", branch: "main", destination: "目标", pending: [], remote: "example", ahead: 0,
    token: "本次范围", entries: [], credentials: [], sensitive: [], problems: [],
  };
  const current = { access: "public" as const, token: view.token };
  expect(() => approve(view)).toThrow("重新核对");
  expect(() => approve(view, { ...current, token: "上次范围" })).toThrow("重新核对");
  expect(() => approve(view, current)).not.toThrow();
  view.credentials.push("教程.txt");
  expect(() => approve(view, { ...current, access: "private" })).toThrow("确认");
  expect(() => approve(view, { ...current, access: "private", confirmedWarnings: true })).not.toThrow();
  view.credentials = [];
  view.sensitive.push("旧记录");
  expect(() => approve(view, current)).toThrow("确认");
  expect(() => approve(view, { ...current, confirmedWarnings:true })).not.toThrow();
  expect(() => approve(view, { ...current, access: "private" })).not.toThrow();
  view.problems.push("需处理");
  expect(() => approve(view, { ...current, access: "private" })).toThrow("需处理");
});

it("UP-01 已知平台单文件上限不扩展到其他远端", () => {
  const limit = 100 * 1024 * 1024;
  const github = "git@github.com:example/demo";
  expect(() => checkSize("原件", limit, github)).not.toThrow();
  expect(() => checkSize("原件", limit + 1, github)).toThrow("原件");
  expect(() => checkSize("原件", limit + 1, "https://example.org/git")).not.toThrow();
});

it("UP-01 仓内路径不按目录、扩展名或文件名过滤，拒绝越界", () => {
  for (const key of ["AGENTS.md", ".harness/agent-protocol/working-agreement.md", "docs/a b.md", "inbox/d/files/x.exe", ".solobase/format.json"]) {
    expect(allowedPath(key), key).toBe(true);
  }
  for (const key of ["x", "projects/app.ts", "docs/.scratch.sololog-tmp", "docs/.env", "tools/settings.json", "docs/id_rsa"]) {
    expect(allowedPath(key), key).toBe(true);
  }
  for (const key of ["docs/../x", "/outside", "../a", ""]) {
    expect(allowedPath(key), key).toBe(false);
  }
  expect(binaryFile("工具.exe", Buffer.from("a"))).toBe(true);
  expect(binaryFile("附件", Buffer.from([0]))).toBe(true);
  expect(binaryFile("说明", Buffer.from("hello"))).toBe(false);
});

it("UP-01 单独存在的密钥、授权头和远端内嵌口令整行隐藏", () => {
  for (const line of ["password=fixture", "Authorization: Bearer demo_only", "https://a:fake@example.org/r", "-----BEGIN PRIVATE KEY-----"]) {
    expect(credential(line), line).toBe(true);
    expect(safeJobText(line)).not.toContain(line);
  }
  expect(safeJobText("git fetch origin")).toBe("git fetch origin");
});

it("UP-01 清单多项、少项和字节变化均指出原路径", () => {
  const expected = new Map([["a", "1"]]);
  expect(() => assertTree(expected, expected, "原件")).not.toThrow();
  expect(() => assertTree(expected, new Map([["a", "2"]]), "提交")).toThrow("a");
  expect(() => assertTree(new Map(), expected, "提交")).toThrow("a");
  expect(() => assertTree(expected, new Map(), "提交")).toThrow("a");
});

it("UP-01 识别私有文章、待办、脚本及跨读取块出现的凭据，不能跟随链接", async () => {
  const root = await makeVault({
    "docs/a.md": "---\ndraft: true\n---",
    "docs/b.md": " ".repeat(65533) + "password=fixture_only",
    "skills/one/scripts/a.sh": "echo ok",
    "inbox/one/file.exe": Buffer.from([0, 1]),
    "docs/public.md": "说明",
  });
  const issues: Issues = { credentials: [], sensitive: [] };
  const inspect = (key: string) => inspectFile(root, key, "", "sha1", issues);
  for (const key of ["docs/a.md", "skills/one/scripts/a.sh", "inbox/one/file.exe", "docs/public.md", "docs/b.md"]) await inspect(key);
  expect(issues.sensitive).toEqual(["skills/one/scripts/a.sh", "inbox/one/file.exe"]);
  expect(issues.credentials).toEqual(["docs/b.md"]);
  expect(JSON.stringify(issues)).not.toContain("fixture_only");
  await fs.link(path.join(root, "docs/a.md"), path.join(root, "docs/c.md"));
  await expect(inspect("docs/c.md")).rejects.toThrow("链接");
  const other = await tempDir();
  await writeFiles(other, { "agent-protocol/working-agreement.md": "库外内容" });
  await fs.symlink(other, path.join(root, ".harness"), "junction");
  await expect(inspect(".harness/agent-protocol/working-agreement.md")).rejects.toThrow("仓库以外");
});

it("UP-01 只接受原文未变且暂存恰好归一化换行的文本", async () => {
  const root = await makeVault({ "a.txt": "中文\r\n", "b.txt": "中文\n", "c.txt": "中文\r\n\0" });
  const hash = (key: string) => inspectFile(root, key, "", "sha1", { credentials: [], sensitive: [] });
  const [a, b, c] = await Promise.all(["a.txt", "b.txt", "c.txt"].map(hash));
  expect(await normalizedLineEndings(root, "a.txt", a, b)).toBe(true);
  expect(await normalizedLineEndings(root, "a.txt", c, b)).toBe(false);
  expect(await normalizedLineEndings(root, "a.txt", a, c)).toBe(false);
  expect(await normalizedLineEndings(root, "b.txt", b, b)).toBe(false);
  expect(await normalizedLineEndings(root, "c.txt", c, b)).toBe(false);
});

it("UP-01 正常约定可读，跨块检查只保留边界，仓外路径拒绝读取", async () => {
  const guide = ".harness/agent-protocol/working-agreement.md";
  const root = await makeVault({ [guide]: "规则", "docs/较长.md": " ".repeat(300) + "password=example\n" + "a".repeat(70000) });
  const issues: Issues = { credentials: [], sensitive: [] };
  await inspectFile(root, guide, "", "sha1", issues);
  await inspectFile(root, "docs/较长.md", "", "sha1", issues);
  expect(issues.credentials).toEqual(["docs/较长.md"]);
  await expect(inspectFile(root,"../outside","","sha1",issues)).rejects.toThrow("仓库");
});

it("UP-01 私有文章可随公开和私有 Git 同步，合法非标准写法取文章头",async()=>{
  for (const header of ["{title: x, draft: true}","'draft': true","draft: true",'"Draft": "true"']) {
    const root=await makeVault({"docs/a.md":"---\n"+header+"\n---\n正文"});
    const entry:UploadReview={repo:root,branch:"main",destination:"本地",pending:[],remote:"example",ahead:0,
      token:"范围",entries:[],credentials: [], sensitive: [],problems:[]};
    await inspectFile(root,"docs/a.md",entry.remote,"sha1",entry);
    expect(()=>approve(entry,{access:"private",token:"范围"})).not.toThrow();
    expect(()=>approve(entry,{access:"public",token:"范围"})).not.toThrow();
  }
});

it("UP-01 长文章头跨越工作区读取块时，判定与完整 Git 对象一致",async()=>{
  const root=await makeVault({"docs/large.md":"---\ndraft: true\ntitle: "+"x".repeat(70000)+"\n---\n正文"});
  const issues:Issues={ credentials: [], sensitive: [] };
  await inspectFile(root,"docs/large.md","","sha1",issues);
  expect(issues).toEqual({ credentials: [], sensitive: [] });
});

it("UP-01 目录、其他资料、私有说明和凭据分别提示",async()=>{
  const marker="---\ndraft: true\n---\n";
  const blocked=["_index.md","docs/x/_index.md","skills/a/SKILL.md","docs/marked.txt"];
  const root=await makeVault({
    ...Object.fromEntries(blocked.map(key=>[key,marker])),
    "docs/title.md":"---\ndraft: [bad\n---\n正文",
    "docs/extra.md":marker+'{"memo":"未公开内容"}',
    "docs/other.md":marker+'{"private":true}',
    "docs/leak.md":marker+"password=fixture_only",
    "docs/body.md":marker+"正文\ndraft: true",
    "docs/long.md":marker+"a".repeat(65535)+"\n---\ndraft: true\n---\n",
  });
  const issues:Issues={ credentials: [], sensitive: [] };
  const checked=[...blocked,"docs/title.md","docs/extra.md","docs/other.md","docs/body.md","docs/long.md"];
  for(const key of [...checked,"docs/leak.md"]) await inspectFile(root,key,"","sha1",issues);
  expect(issues.sensitive).toEqual(checked);
  expect(issues.credentials).toEqual(["docs/leak.md"]);
});

it("UP-01 只在待推对象中存在的旧文章也按实际对象头核对",async()=>{
  const {git}=await import("../gitHelpers.ts");
  const root=await makeVault({"docs/old.md":"---\n{title: 旧文, draft: true}\n---\n旧文"});
  git(root,"init","-q");
  const id=git(root,"hash-object","-w","docs/old.md").trim();
  git(root,"update-index","--add","--cacheinfo","100644,"+id+",docs/old.md");
  await fs.unlink(path.join(root,"docs/old.md"));
  const staged=await readTree(root);
  expect(staged.get("docs/old.md")).toBe(id);
  const tree=git(root,"write-tree").trim();
  expect(await readTree(root,tree)).toEqual(staged);
  const issues: Issues = { credentials: [], sensitive: [] };
  await auditObject(root,"docs/old.md",id,"旧提交 docs/old.md",issues,"");
  expect(issues.sensitive).toEqual([]);
  await auditObject(root,"skills/a/SKILL.md",id,"旧提交 skills/a/SKILL.md",issues,"");
  expect(issues.sensitive).toEqual(["旧提交 skills/a/SKILL.md"]);
  expect(issues.credentials).toEqual([]);
});
