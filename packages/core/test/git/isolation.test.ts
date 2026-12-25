import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { upload } from "./approved.ts";
import { enableFormat, requireLegacyDelivery } from "../../src/git/isolation.ts";
import { cloneRepo, git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, writeFiles } from "../helpers.ts";
import { logText } from "../jobRun.ts";

afterEach(cleanupTempDirs);

const original = { "_index.md": "首页\n", "docs/收集箱/旧文章.md": "---\ndraft: true\n---\n保留旧文章" };

it("P-1 IN-01 公开上传前提示待办、工具和脚本，未确认不上传或删除原件", async () => {
  const { work, remote } = await makeRepoPair(original);
  const head = git(remote, "rev-parse", "main");
  const files = {
    "inbox/1/draft.json": "PRIVATE_DRAFT",
    "skills/2/scripts/test.sh": "PRIVATE_SCRIPT",
    "tools/3/tool.exe": "PRIVATE_TOOL",
    ".solobase/archive/4.json": "PARTIAL",
  };
  await writeFiles(work, files);
  const job = await upload(work, "public");
  expect(job).toMatchObject({ status: "failed", message: expect.stringContaining("确认") });
  expect(logText(job).join("\n")).not.toContain("$ git add");
  expect(git(work, "diff", "--cached", "--name-only")).toBe("");
  expect(git(remote, "rev-parse", "main")).toBe(head);
  for (const [name, expected] of Object.entries(files)) {
    expect(await fs.readFile(path.join(work, name), "utf8")).toBe(expected);
  }
});

it("P-1 暂存的工具在工作区已删除，公开前仍须确认并保留未确认的暂存区", async () => {
  const { work } = await makeRepoPair(original);
  await writeFiles(work, { "Tools/test.exe": "STAGED_ONLY" });
  git(work, "add", ".");
  await fs.rm(path.join(work, "Tools"), { recursive: true });
  const job = await upload(work, "public");
  expect(job).toMatchObject({ status: "failed", message: expect.stringContaining("确认") });
  await expect(enableFormat(work)).rejects.toThrow("暂存");
  expect(git(work, "show", ":Tools/test.exe")).toBe("STAGED_ONLY");
});

it("P-1 IN-01 待推历史含已删除的敏感脚本，未确认不公开", async () => {
  const { work, remote } = await makeRepoPair(original);
  const head = git(remote, "rev-parse", "main");
  await writeFiles(work, { "skills/s/scripts/a.sh": "OLD_SCRIPT" });
  git(work, "add", ".");
  git(work, "commit", "-qm", "误加脚本");
  git(work, "rm", "-qr", "skills");
  git(work, "commit", "-qm", "从工作区删除");
  expect(await upload(work, "public")).toMatchObject({ status: "failed", message: expect.stringContaining("确认") });
  await expect(enableFormat(work)).rejects.toThrow("历史");
  expect(git(remote, "rev-parse", "main")).toBe(head);
});

it("P-1 IN-01 第二台电脑合并引入新变更后重新核对，禁止再次启用", async () => {
  const { work, remote } = await makeRepoPair(original);
  const second = await cloneRepo(remote);
  await writeFiles(work, { "inbox/new/draft.json": "PRIVATE_DRAFT" });
  git(work, "add", ".");
  git(work, "commit", "-qm", "来自新客户端");
  git(work, "push", "-q");
  const head = git(remote, "rev-parse", "main");
  await writeFiles(second, { "docs/b.md": "本地未推送" });
  git(second, "fetch", "-q");
  await expect(requireLegacyDelivery(second)).rejects.toThrow("历史");
  expect(git(second, "ls-files")).not.toContain("inbox/");
  const job = await upload(second);
  expect(job).toMatchObject({ status: "failed", message: expect.stringContaining("重新核实") });
  expect(logText(job).join("\n")).not.toContain("$ git push");
  expect(git(second, "ls-files")).toContain("inbox/");
  expect(git(remote, "rev-parse", "main")).toBe(head);
  await expect(enableFormat(second)).rejects.toThrow(/同名目录/);
  expect(await fs.readdir(second)).not.toContain(".solobase");
});
