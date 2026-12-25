import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { settingsSchema } from "../../src/contract/settings.ts";
import type { JobContext } from "../../src/jobs/runner.ts";
import { complete, deliver, deployment, type Target } from "../../src/publish/target.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { configureRepo, git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";
import { logText, runJob } from "../jobRun.ts";

afterEach(cleanupTempDirs);

const site = { "index.html": "首页", "图 [1]/图标.png": new Uint8Array([0, 255, 1]) };

async function fixture(existing?: Record<string, string>) {
  const { work, remote } = existing ? await makeRepoPair(existing) : { work: await tempDir(), remote: await tempDir() };
  if (!existing) {
    git(remote, "init", "--bare", "-b", "main");
    git(work, "init", "-b", "main");
    configureRepo(work);
    git(work, "remote", "add", "static", remote);
  }
  const settings = settingsSchema.parse({ deployRepoPath: work });
  const data = await tempDir();
  const output = await tempDir();
  await writeFiles(output, site);
  const manifest = Object.fromEntries(Object.entries(site).map(([file, bytes]) => [file, sha256Hex(bytes)]));
  const review = () => deployment(settings, data);
  const publish = (target: Target, adjust?: (job: JobContext) => JobContext, recheck = async () => {}) =>
    runJob("publish", async (job) => {
      const message = await deliver(adjust ? adjust(job) : job, target, output, manifest, recheck);
      return { status: "success", message };
    });
  return { work, remote, data, settings, output, review, publish, manifest };
}

describe("PUB-02 核准静态站点的 Git 交付", { timeout: 90000 }, () => {
  it("首次部署到未设 upstream 的空分支，补记已送达不会重推，正常无改动仍推送", async () => {
    const { remote, work, review, publish } = await fixture();
    const first = await review();
    expect(first).toMatchObject({ files: {}, head: "", branch: "main", remote });
    const job = await publish(first);
    expect(job.status, job.message ?? "").toBe("success");
    const head = git(remote, "rev-parse", "main").trim();
    expect(job.message).toBe(head);
    expect(job.result.commitMessage).toMatch(/^docs: update \d{4}-\d{2}-\d{2}$/);
    expect(git(remote, "show", "main:index.html")).toBe("首页");
    expect(await fs.readFile(path.join(work, "图 [1]/图标.png"))).toEqual(Buffer.from(site["图 [1]/图标.png"]));
    const after = await review();
    expect(after.recovery).toMatch(/已推送/);
    expect(after.prior).toBeUndefined();
    const resume = await publish(after);
    expect(resume.message).toBe(head);
    expect(logText(resume).join("\n")).not.toContain("$ git push");
    await complete(after);
    const unchanged = await review();
    expect(unchanged.recovery).toBeUndefined();
    const repeated = await publish(unchanged);
    expect(repeated.message).toBe(head);
    expect(logText(repeated).join("\n")).toContain("$ git push");
    expect(logText(repeated).join("\n")).not.toContain("$ git commit");
    await complete(unchanged);
  });

  it("移除核准旧页，断网后要求同批字节，经核验只补推，不再提交", async () => {
    const { work, remote, manifest, review, publish } = await fixture({ "旧.html": "待撤", "index.html": "旧首页" });
    const target = await review();
    const failed = await publish(target, (job) => ({
      ...job,
      async run(program, args, options) {
        if (args.includes("push")) throw new Error("模拟断网");
        return job.run(program, args, options);
      },
    }));
    expect(failed.status).toBe("failed");
    const head = git(work, "rev-parse", "HEAD").trim();
    expect(head).not.toBe(target.head);
    expect(git(remote, "rev-parse", "main").trim()).toBe(target.head);
    const retry = await review();
    expect(retry.recovery).toMatch(/待推/);
    expect(retry.prior).toEqual({ head: target.head, files: target.files });
    const expected = manifest["index.html"];
    manifest["index.html"] = sha256Hex("另一版");
    expect((await publish(retry)).message).toMatch(/清单|产物/);
    manifest["index.html"] = expected;
    const delivered = await publish(retry);
    expect(delivered.message).toBe(head);
    expect(git(remote, "rev-parse", "main").trim()).toBe(head);
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).not.toContain("旧.html");
    await complete(retry);
  });

  it("预览拦截部署树未跟踪、已暂存、未知待推历史、地址或分支不符", async () => {
    const { settings, data, work, review } = await fixture({ "index.html": "旧" });
    await expect(deployment({ ...settings, deployBranch: "wrong" }, data)).rejects.toThrow(/分支/);
    await expect(deployment({ ...settings, deployRepoUrl: "https://example.invalid/wrong" }, data)).rejects.toThrow(/地址/);
    await writeFiles(work, { "user.txt": "自用文件" });
    await expect(review()).rejects.toThrow(/工作树/);
    git(work, "add", "user.txt");
    await expect(review()).rejects.toThrow(/暂存/);
    git(work, "commit", "-m", "unknown");
    await expect(review()).rejects.toThrow(/远端|待推/);
  });

  it("已绑定推送地址再次被 Git 的 pushInsteadOf 改写时停下", async () => {
    const { remote, work, review } = await fixture();
    const redirected = await tempDir();
    git(redirected, "init", "--bare", "-b", "main");
    git(work, "remote", "set-url", "--push", "static", remote);
    git(work, "config", "url." + redirected + ".pushInsteadOf", remote);
    expect(git(work, "remote", "get-url", "--push", "static").trim()).toBe(remote);
    await expect(review()).rejects.toThrow("地址已被");
  });

  it("构建后源授权、产物或目标变化均不写部署根", async () => {
    const { work, output, review, publish } = await fixture();
    const target = await review();
    const changed = await publish(target, undefined, async () => { throw new Error("已撤权"); });
    expect(changed.message).toContain("已撤权");
    await writeFiles(output, { "index.html": "核准后替换" });
    expect((await publish(target)).message).toMatch(/产物/);
    await writeFiles(output, site);
    await writeFiles(work, { "index.html": "手工页" });
    expect((await publish(target)).message).toMatch(/工作树/);
    expect(await fs.readFile(path.join(work, "index.html"), "utf8")).toBe("手工页");
    expect(git(work, "ls-files")).toBe("");
  });

  it("提交钩子改写后即使工作树已干净也不交付", async () => {
    const { work, remote, review, publish } = await fixture({ "index.html": "旧" });
    const target = await review();
    const hooks = await tempDir();
    git(work, "config", "core.hooksPath", hooks);
    await fs.writeFile(path.join(hooks, "pre-commit"), "#!/bin/sh\nprintf 'unexpected' > index.html\ngit add -- index.html\n", { mode: 0o755 });
    const job = await publish(target);
    expect(job.message).toMatch(/部署|产物|清单/);
    expect(git(work, "status", "--porcelain")).toBe("");
    expect(git(remote, "rev-parse", "main").trim()).toBe(target.head);
    await expect(review()).rejects.toThrow(/回执|远端|待推/);
  });
});
