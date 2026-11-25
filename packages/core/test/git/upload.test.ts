import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changeDiff, changeKind, listChanges } from "../../src/git/changes.ts";
import { runUpload } from "../../src/git/upload.ts";
import { cloneRepo, git, makeRepoPair, remoteHeadMessage } from "../gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";
import { logText, runJob } from "../jobRun.ts";

afterEach(cleanupTempDirs);

const FIXED = new Date(2026, 10, 23, 9, 8, 7);

const upload = (repo: string) => runJob("upload", (context) => runUpload(context, repo, () => FIXED));

describe("P-1 一键上传", () => {
  it("P-1 有改动：add、commit、pull、push，提交信息带时间；中文文件名原样显示", async () => {
    const { remote, work } = await makeRepoPair({ "_index.md": "首页\n", "docs/a.md": "a\n" });
    await writeFiles(work, { "docs/a.md": "a 改了\n", "docs/新文章.md": "新的\n" });
    const job = await upload(work);
    expect(job.status).toBe("success");
    expect(job.message).toBe("上传完成：docs: update 2026-11-23 09:08:07");
    expect(job.result.commitMessage).toBe("docs: update 2026-11-23 09:08:07");
    expect(job).toMatchObject({ stage: "push", skipped: [] });
    expect(remoteHeadMessage(remote)).toBe("docs: update 2026-11-23 09:08:07");
    expect(logText(job)).toEqual(
      expect.arrayContaining([
        "$ git add -- . :(exclude,glob)**/*.sololog-tmp",
        '$ git commit -m "docs: update 2026-11-23 09:08:07"',
        "$ git fetch",
        "$ git merge --no-edit @{upstream}",
        "$ git push",
      ]),
    );
    expect(logText(job).join("\n")).toContain("docs/新文章.md");
    expect(git(work, "status", "--porcelain")).toBe("");
  });

  it("P-1 应用写到一半留下的临时文件（.xxx.sololog-tmp）不提交，也不算未上传的改动（M5 核查）", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "a\n" });
    await writeFiles(work, { "docs/a.md": "a 改了\n", "docs/sub/.b.md.1a2b3c4d.sololog-tmp": "写到一半", ".c.md.00000000.sololog-tmp": "根上的" });
    expect((await listChanges(work)).entries.map((entry) => entry.path)).toEqual(["docs/a.md"]);
    const job = await upload(work);
    expect(job.status).toBe("success");
    expect(git(work, "ls-files")).not.toContain("sololog-tmp");
    expect(git(work, "status", "--porcelain", "--untracked-files=all")).toContain("sololog-tmp");
  });

  it("P-1 没有改动：拉取以后没有要推送的，跳过提交和推送", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "a\n" });
    const job = await upload(work);
    expect(job).toMatchObject({ status: "success", stage: "pull", skipped: ["commit", "push"], message: "git pull 完成后未检测到仓库变更，任务已结束" });
  });

  it("P-1 没有新改动、但有没推送的提交（上次推送失败或中途取消）：推上去", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "a\n" });
    await writeFiles(work, { "docs/a.md": "本地提交了\n" });
    git(work, "commit", "-q", "-am", "local only");
    const job = await upload(work);
    expect(job).toMatchObject({ status: "success", stage: "push", skipped: ["commit"], message: "上传完成：推送了之前的 1 个提交" });
    expect(remoteHeadMessage(remote)).toBe("local only");
  });

  it("P-1 配了 pull.rebase=true、有没提交的改动：照样上传（先提交再合并）", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "a\n", "docs/b.md": "b\n" });
    git(work, "config", "pull.rebase", "true");
    const other = await cloneRepo(remote);
    await writeFiles(other, { "docs/b.md": "另一台电脑改的 b\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await writeFiles(work, { "docs/a.md": "这台电脑改的 a\n" });
    const job = await upload(work);
    expect(job.status).toBe("success");
    expect(git(remote, "show", "main:docs/a.md")).toBe("这台电脑改的 a\n");
    expect(git(remote, "show", "main:docs/b.md")).toBe("另一台电脑改的 b\n");
  });

  it("P-1 两边都有新提交、没配 pull 的策略：合并后推送", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "a\n", "docs/b.md": "b\n" });
    const other = await cloneRepo(remote);
    await writeFiles(other, { "docs/b.md": "另一台电脑的\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await writeFiles(work, { "docs/a.md": "上次没推上去的\n" });
    git(work, "commit", "-q", "-am", "local");
    const job = await upload(work);
    expect(job).toMatchObject({ status: "success" });
    expect(git(remote, "show", "main:docs/a.md")).toBe("上次没推上去的\n");
    expect(git(remote, "show", "main:docs/b.md")).toBe("另一台电脑的\n");
  });

  it("P-2 两台电脑改了同一篇、这边还没提交：先提交，合并时记「冲突」，列出冲突文件，不推送", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "原来的\n" });
    const other = await cloneRepo(remote);
    await writeFiles(other, { "docs/a.md": "另一台电脑改的\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await writeFiles(work, { "docs/a.md": "这台电脑改的\n" });
    const job = await upload(work);
    expect(job.status).toBe("conflict");
    expect(job.message).toBe("git pull 出现冲突，请先解决冲突后再上传");
    expect(job.result.conflictFiles).toEqual(["docs/a.md"]);
    expect(remoteHeadMessage(remote)).toBe("other");

    // 没解决（文件里还有冲突标记）就再点上传：拦下，不把标记提交上去
    const again = await upload(work);
    expect(again).toMatchObject({ status: "conflict", message: "上次拉取的冲突还没解决（文件里还有冲突标记），请先改好再上传" });
    expect(remoteHeadMessage(remote)).toBe("other");

    // 改好以后再上传：提交（完成合并）、推送
    await writeFiles(work, { "docs/a.md": "两边合起来的\n" });
    const resolved = await upload(work);
    expect(resolved.status).toBe("success");
    expect(git(remote, "show", "main:docs/a.md")).toBe("两边合起来的\n");
  });

  it("P-2 冲突后改回自己的版本（和本地的一样）：再上传照样完成合并、推送，不会一直卡住", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "原来的\n" });
    const other = await cloneRepo(remote);
    await writeFiles(other, { "docs/a.md": "另一台电脑改的\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await writeFiles(work, { "docs/a.md": "这台电脑改的\n" });
    expect((await upload(work)).status).toBe("conflict");
    await writeFiles(work, { "docs/a.md": "这台电脑改的\n" });
    const resolved = await upload(work);
    expect(resolved).toMatchObject({ status: "success", message: "上传完成：docs: update 2026-11-23 09:08:07" });
    expect(logText(resolved)).toContain("上次拉取的合并还没做完，这次的提交完成它");
    expect(git(remote, "show", "main:docs/a.md")).toBe("这台电脑改的\n");
    expect((await upload(work)).status).toBe("success");
  });

  it("P-2 没法在文件里改的冲突（图片两边都改了、一边改一边删）：说明文件夹里留的是哪一份，重新上传就用它", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "会被删的\n", "docs/b.md": "b\n" });
    await fs.writeFile(path.join(work, "docs", "pic.png"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    git(work, "add", ".");
    git(work, "commit", "-q", "-m", "pic");
    git(work, "push", "-q");
    const other = await cloneRepo(remote);
    await fs.writeFile(path.join(other, "docs", "pic.png"), Buffer.from([0x89, 0x50, 0x00, 0x02]));
    await writeFiles(other, { "docs/a.md": "另一台电脑改了它\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await fs.writeFile(path.join(work, "docs", "pic.png"), Buffer.from([0x89, 0x50, 0x00, 0x03]));
    await fs.rm(path.join(work, "docs", "a.md"));
    const job = await upload(work);
    expect(job.status).toBe("conflict");
    expect(job.result.conflictFiles).toEqual(["docs/a.md", "docs/pic.png"]);
    expect(job.result.conflictNotes).toEqual([
      expect.stringMatching(/^docs\/a\.md：这台电脑删了它，另一边改了它。文件夹里现在是另一边改过的版本/),
      expect.stringMatching(/^docs\/pic\.png：两边都改了，这类文件没法合并。文件夹里现在是这台电脑上的版本/),
    ]);
    // 照说明的做：图片用这台电脑的，那篇文章保留另一边改过的
    const again = await upload(work);
    expect(again.status).toBe("success");
    expect(git(remote, "show", "main:docs/a.md")).toBe("另一台电脑改了它\n");
    expect([...(await fs.readFile(path.join(work, "docs", "pic.png")))]).toEqual([0x89, 0x50, 0x00, 0x03]);
  });

  it("P-1 不在分支上（分离的 HEAD）、分支没有远端分支：动手之前就失败，不生成提交", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "a\n" });
    git(work, "checkout", "-q", "--detach");
    await writeFiles(work, { "docs/a.md": "改了\n" });
    const detached = await upload(work);
    expect(detached).toMatchObject({ status: "failed", stage: null });
    expect(detached.message).toMatch(/不在任何分支上/);
    git(work, "checkout", "-q", "-b", "local-only");
    const noUpstream = await upload(work);
    expect(noUpstream).toMatchObject({ status: "failed", stage: null });
    expect(noUpstream.message).toMatch(/分支 local-only 没有对应的远端分支.*git push -u origin local-only/);
    expect(git(work, "log", "-1", "--format=%s").trim()).toBe("init");
  });

  it("P-1 只推送以前的提交时，提示里的个数不算合并提交", async () => {
    const { remote, work } = await makeRepoPair({ "docs/a.md": "a\n", "docs/b.md": "b\n" });
    const other = await cloneRepo(remote);
    await writeFiles(other, { "docs/b.md": "另一台电脑的\n" });
    git(other, "commit", "-q", "-am", "other");
    git(other, "push", "-q");
    await writeFiles(work, { "docs/a.md": "上次没推上去的\n" });
    git(work, "commit", "-q", "-am", "local");
    expect((await upload(work)).message).toBe("上传完成：推送了之前的 1 个提交");
  });

  it("P-1 拉取失败（远端没了）：任务失败，消息里带命令和它的错误输出", async () => {
    const { work, remote } = await makeRepoPair({ "docs/a.md": "a\n" });
    await fs.rm(remote, { recursive: true, force: true });
    const job = await upload(work);
    expect(job.status).toBe("failed");
    expect(job.message).toMatch(/^git fetch 执行失败：/);
  });

  it("P-1 内容仓库不是 git 仓库、只是上层仓库里的一个子目录：都失败并说明", async () => {
    const dir = await tempDir("plain");
    const job = await upload(dir);
    expect(job).toMatchObject({ status: "failed", stage: null });
    expect(job.message).toBe(`内容仓库不是 git 仓库：${dir}`);
    const { work } = await makeRepoPair({ "docs/a.md": "a\n" });
    const nested = await upload(path.join(work, "docs"));
    expect(nested.status).toBe("failed");
    expect(nested.message).toMatch(/^内容仓库不是 git 仓库的根目录：/);
  });
});

describe("P-3 未上传的改动", () => {
  it("P-3 git status 的状态码分成新增、修改、删除、改名、冲突", () => {
    expect(changeKind({ index: "?", working_dir: "?" })).toBe("added");
    expect(changeKind({ index: "A", working_dir: " " })).toBe("added");
    expect(changeKind({ index: " ", working_dir: "M" })).toBe("modified");
    expect(changeKind({ index: "M", working_dir: "M" })).toBe("modified");
    expect(changeKind({ index: " ", working_dir: "D" })).toBe("deleted");
    expect(changeKind({ index: "R", working_dir: " " })).toBe("renamed");
    expect(changeKind({ index: "U", working_dir: "U" })).toBe("conflicted");
    expect(changeKind({ index: "A", working_dir: "A" })).toBe("conflicted");
  });

  it("P-3 列出新增、修改、删除、改名的文件，以及没推送的提交数", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "a\n", "docs/b.md": "b\n", "docs/old.md": "旧名字\n" });
    await writeFiles(work, { "docs/a.md": "a 改了\n", "docs/中文.md": "新的\n" });
    await fs.rm(path.join(work, "docs", "b.md"));
    git(work, "mv", "docs/old.md", "docs/new.md");
    const view = await listChanges(work);
    expect(view.ahead).toBe(0);
    expect(view.entries).toEqual([
      { path: "docs/a.md", kind: "modified" },
      { path: "docs/b.md", kind: "deleted" },
      { path: "docs/new.md", from: "docs/old.md", kind: "renamed" },
      { path: "docs/中文.md", kind: "added" },
    ]);
  });

  it("P-3 已跟踪的给 git diff 的补丁，新增的给全文；不在改动里的文件不给看", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "第一行\n" });
    await writeFiles(work, { "docs/a.md": "第一行\n第二行\n", "docs/中文.md": "新文章的全文\n", "secret.txt": "x" });
    git(work, "add", "secret.txt");
    git(work, "commit", "-q", "-m", "secret");
    const modified = await changeDiff(work, "docs/a.md");
    expect(modified.kind).toBe("modified");
    expect(modified.patch).toContain("+第二行");
    const added = await changeDiff(work, "docs/中文.md");
    expect(added).toEqual({ path: "docs/中文.md", kind: "added", content: "新文章的全文\n" });
    await expect(changeDiff(work, "secret.txt")).rejects.toMatchObject({ code: "not_found" });
    await expect(changeDiff(work, "../outside.md")).rejects.toMatchObject({ code: "not_found" });
  });

  it("P-3 新增的二进制文件不显示内容", async () => {
    const { work } = await makeRepoPair({ "docs/a.md": "a\n" });
    await writeFiles(work, { "docs/assets/a.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]) });
    expect(await changeDiff(work, "docs/assets/a.png")).toEqual({ path: "docs/assets/a.png", kind: "added", binary: true });
  });
});
