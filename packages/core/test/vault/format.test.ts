import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { enableFormat, requireLegacyDelivery } from "../../src/git/isolation.ts";
import { inspectFormat } from "../../src/vault/format.ts";
import { cloneRepo, git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

it("WS-03 IN-01 初次打开仅盘点，确认后只建立一次格式记录，第二个检出沿用身份", async () => {
  const { remote, work } = await makeRepoPair({ "_index.md": "首页", "docs/收集箱/a.md": "保留" });
  expect(await inspectFormat(work)).toEqual({});
  expect(git(work, "status", "--porcelain")).toBe("");
  const sourceId = await enableFormat(work);
  expect(sourceId).toMatch(/^[a-f0-9-]{36}$/);
  expect(await enableFormat(work)).toBe(sourceId);
  await expect(requireLegacyDelivery(work)).rejects.toThrow("已启用新格式");
  expect(await fs.readdir(path.join(work, ".solobase"))).toEqual(["format.json"]);
  git(work, "add", ".");
  git(work, "commit", "-qm", "模拟受管交付");
  git(work, "push", "-q");
  expect(await inspectFormat(await cloneRepo(remote))).toEqual({ sourceId });
});

it("IN-01 首个提交之前的本地 Git 仓库没有待推历史，仍可启用", async () => {
  const root = await tempDir();
  git(root, "init", "-q", "--initial-branch=main");
  const sourceId = await enableFormat(root);
  expect(await inspectFormat(root)).toEqual({ sourceId });
});

it("IN-01 锁失效或切库不启用，非 Git 本地文库仍能使用", async () => {
  const root = await tempDir();
  await writeFiles(root, { "_index.md": "原首页" });
  await expect(enableFormat(root, () => { throw new Error("已切库"); })).rejects.toThrow("已切库");
  expect(await fs.readdir(root)).toEqual(["_index.md"]);
  const sourceId = await enableFormat(root);
  expect(await inspectFormat(root)).toEqual({ sourceId });
});

it("IN-01 保留名遇到已有同名文件、目录或链接时不接管", async () => {
  for (const name of [".solobase", "bookmarks", "tools", "skills", "agents", "workflows", "Inbox"]) {
    const root = await tempDir();
    await writeFiles(root, { [name]: "原件" });
    await expect(enableFormat(root)).rejects.toThrow(name);
    expect(await fs.readFile(path.join(root, name), "utf8")).toBe("原件");
  }
  const root = await tempDir();
  await fs.mkdir(path.join(root, "inbox"));
  await expect(enableFormat(root)).rejects.toThrow("inbox");
  const mixedCase = await tempDir();
  await fs.mkdir(path.join(mixedCase, "Skills"));
  await fs.mkdir(path.join(mixedCase, ".solobase"));
  await expect(enableFormat(mixedCase)).rejects.toThrow("Skills");
  const link = await tempDir();
  await fs.symlink(root, path.join(link, ".solobase"), "junction");
  await expect(enableFormat(link)).rejects.toThrow(".solobase");
});

it("IN-01 未知格式、缺记录或损坏不重建", async () => {
  const root = await tempDir();
  await fs.mkdir(path.join(root, ".solobase"));
  const file = ".solobase/format.json";
  for (const value of ["", "坏", '{"version":99}', '{"version":1,"sourceId":".."}']) {
    if (value) await writeFiles(root, { [file]: value });
    await expect(enableFormat(root)).rejects.toThrow(/格式/);
    if (value) expect(await fs.readFile(path.join(root, file), "utf8")).toBe(value);
  }
});
