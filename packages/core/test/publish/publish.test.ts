import { staleFiles } from "../../src/contract/jobs.ts";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fakeHugoBin, cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runPublish } from "../../src/publish/deploy.ts";
import {
  basePathsOf,
  buildsDrafts,
  checkPrivate,
  configArgs,
  deleteStaleFiles,
  hugoProgram,
  listArgs,
  pageFileFor,
  parsePages,
  type PrivatePage,
  privatePages,
  staticDirsOf,
  urlForms,
} from "../../src/publish/privateCheck.ts";
import { git, makeRepoPair, remoteHeadMessage } from "../gitHelpers.ts";
import { logText, runJob } from "../jobRun.ts";

const FIXED = new Date(2026, 10, 23, 9, 8, 7);
const PRIVATE = { path: "content/docs/private.md", title: "私有文章", permalink: "https://example.com/docs/private/" };
const ENV_KEYS = ["FAKE_HUGO_DEST", "FAKE_HUGO_DRAFTS", "FAKE_HUGO_PAGES", "FAKE_HUGO_BUILD_DRAFTS", "FAKE_HUGO_HASH", "FAKE_HUGO_BASEURL"];
const savedEnv: Record<string, string | undefined> = {};
const OLD = new Date(2020, 0, 1);

beforeEach(() => {
  ENV_KEYS.forEach((key) => {
    savedEnv[key] = process.env[key];
  });
});

afterEach(async () => {
  ENV_KEYS.forEach((key) => {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  });
  await cleanupTempDirs();
});

const draft = (page: { path: string; title: string; permalink: string }, reason: PrivatePage["reason"] = "draft"): PrivatePage => ({
  ...page,
  draft: reason === "draft",
  kind: "page",
  reason,
});


async function age(root: string, files: string[]): Promise<void> {
  for (const file of files) {
    await fs.utimes(path.join(root, ...file.split("/")), OLD, OLD);
  }
}

async function setup(drafts = [PRIVATE], deployFiles: Record<string, string> = { "README.md": "部署仓库\n" }) {
  const hugoRoot = await tempDir("hugo");
  const { remote, work: deployRoot } = await makeRepoPair(deployFiles);
  const hugo = await fakeHugoBin();
  process.env.FAKE_HUGO_DEST = deployRoot;
  process.env.FAKE_HUGO_DRAFTS = JSON.stringify(drafts);
  const publish = (buildCommand = `"${hugo}" --minify`) =>
    runJob("publish", (context) => runPublish(context, { hugoRoot, deployRoot, buildCommand, now: () => FIXED }));
  return { hugoRoot, deployRoot, remote, hugo, publish };
}

it("P-4 MEM-09 旧部署目录混入记忆包时不暂存、不推送", async () => {
  const {deployRoot, remote, publish} = await setup([]);
  const head = git(remote, "rev-parse", "main");
  await writeFiles(deployRoot, { "HINDSIGHT.ZIP": "PRIVATE_ZIP_ONLY" });
  const job = await publish();
  expect(job).toMatchObject({status:"failed",message:expect.stringContaining("记忆包")});
  expect(git(deployRoot, "diff", "--cached", "--name-only")).toBe("");
  expect(git(remote, "rev-parse", "main")).toBe(head);
});

it("P-4 IN-01 另一台电脑取回新目录后，未发现默认挂载也不能启动旧构建", async () => {
  const { hugoRoot, deployRoot, remote, hugo } = await setup();
  const { work: vaultRoot } = await makeRepoPair({
    "_index.md": "首页",
    "docs/a.md": "公开文章",
    "inbox/new/draft.json": "PRIVATE_DRAFT",
  });
  const head = git(remote, "rev-parse", "main");
  const input = { vaultRoot, hugoRoot, deployRoot, buildCommand: `"${hugo}" --minify` };
  const job = await runJob("publish", context => runPublish(context, input));
  expect(job).toMatchObject({ status: "failed", message: expect.stringContaining("旧发布") });
  expect(logText(job).join("\n")).not.toContain("--minify");
  expect(git(remote, "rev-parse", "main")).toBe(head);
  expect(git(deployRoot, "status", "--porcelain")).toBe("");
});

it("P-4 IN-01 已切换到纯旧文库，Hugo 仍挂载含待办的上一个仓库时也须暂停旧发布", async () => {
  const { hugoRoot, deployRoot, hugo } = await setup();
  const vaultRoot = await tempDir();
  const previous = await tempDir();
  await writeFiles(vaultRoot, { "_index.md": "当前" });
  await writeFiles(previous, { "inbox/draft.json": "PRIVATE_DRAFT" });
  await fs.symlink(previous, path.join(hugoRoot, "content"), "junction");
  const input = { vaultRoot, hugoRoot, deployRoot, buildCommand: `"${hugo}" --minify` };
  const job = await runJob("publish", context => runPublish(context, input));
  expect(job).toMatchObject({ status: "failed", message: expect.stringContaining("旧发布") });
  expect(logText(job).join("\n")).not.toContain("--minify");
});

describe("P-5 私有检查的规则", () => {
  it("P-5 构建命令会不会构建草稿：按 pflag 的规则认", () => {
    for (const argv of [["-D"], ["--minify", "-DF"], ["-vD"], ["-D=true"], ["-D=1"], ["--buildDrafts"], ["--buildDrafts=t"], ["--buildDrafts=True"]]) {
      expect(buildsDrafts(["hugo", ...argv]), argv.join(" ")).toBe(true);
    }
    for (const argv of [["--buildDrafts=false"], ["-D=false"], ["-d", "../public"], ["-dDocs"], ["--minify"], ["-bhttps://a.com/D"]]) {
      expect(buildsDrafts(["hugo", ...argv]), argv.join(" ")).toBe(false);
    }
  });

  it("私有检查用构建命令里的 hugo，带上决定配置、内容目录、站点地址的参数", () => {
    // 带路径的 hugo：按这台电脑的路径写法（Windows 是 C:\tools\hugo.exe，macOS 是 /tools/hugo.exe）
    const hugoPath = path.join(path.parse(process.cwd()).root, "tools", "hugo.exe");
    expect(hugoProgram([hugoPath, "--minify"])).toBe(hugoPath);
    expect(hugoProgram(["npm", "run", "build"])).toBe("hugo");
    expect(listArgs(["hugo", "--minify", "--config", "a.toml", "-e", "production", "--contentDir=../docs", "-b", "https://x/y/"])).toEqual([
      "list",
      "all",
      "--config",
      "a.toml",
      "-e",
      "production",
      "--contentDir=../docs",
      "-b",
      "https://x/y/",
    ]);
    expect(configArgs(["npm", "run", "build", "--config", "x"])).toEqual(["config", "--format", "json"]);
  });

  it("P-5 解析 hugo list all：草稿、种类；Windows 的反斜杠路径换成 /；看不懂时报错", () => {
    const output = [
      "Start building sites …",
      "path,slug,title,date,expiryDate,publishDate,draft,permalink,kind,section",
      'content\\docs\\a.md,,"标题, 带逗号",2026-01-01,,,true,https://example.com/docs/a/,page,docs',
      "content/docs/b.md,,公开的,2026-01-01,,,false,https://example.com/docs/b/,page,docs",
      "content/docs/hidden/_index.md,,不渲染,2026-01-01,,,true,,section,docs",
      "",
    ].join("\n");
    expect(parsePages(output)).toEqual([
      { path: "content/docs/a.md", title: "标题, 带逗号", permalink: "https://example.com/docs/a/", draft: true, kind: "page" },
      { path: "content/docs/b.md", title: "公开的", permalink: "https://example.com/docs/b/", draft: false, kind: "page" },
      { path: "content/docs/hidden/_index.md", title: "不渲染", permalink: "", draft: true, kind: "section" },
    ]);
    expect(parsePages("")).toEqual([]);
    expect(() => parsePages("content/docs/a.md\n")).toThrow(/看不懂/);
    expect(() => parsePages("path,title,permalink\ncontent/a.md,x,https://e/a/\n")).toThrow(/draft/);
  });

  it("P-5 私有目录（目录页是草稿）里没写 draft 的文章也算私有：Hugo 照样发布它们", () => {
    const pages = [
      { path: "content/_index.md", title: "首页", permalink: "https://e/", draft: false, kind: "home" },
      { path: "content/docs/日记/_index.md", title: "日记", permalink: "https://e/docs/日记/", draft: true, kind: "section" },
      { path: "content/docs/日记/a.md", title: "某天", permalink: "https://e/docs/日记/a/", draft: false, kind: "page" },
      { path: "content/docs/日记本/b.md", title: "不相干", permalink: "https://e/docs/日记本/b/", draft: false, kind: "page" },
      { path: "content/docs/c.md", title: "草稿", permalink: "https://e/docs/c/", draft: true, kind: "page" },
      // 目录页是 _index.html；不渲染的目录页（build.render: never）没有地址，照样算私有目录
      { path: "content/docs/html/_index.html", title: "网页目录", permalink: "https://e/docs/html/", draft: true, kind: "section" },
      { path: "content/docs/html/d.md", title: "网页目录里的", permalink: "https://e/docs/html/d/", draft: false, kind: "page" },
      { path: "content/docs/hidden/_index.md", title: "不渲染", permalink: "", draft: true, kind: "section" },
      { path: "content/docs/hidden/e.md", title: "不渲染目录里的", permalink: "https://e/docs/hidden/e/", draft: false, kind: "page" },
    ];
    expect(privatePages(pages).map((page) => [page.title, page.reason])).toEqual([
      ["日记", "draft"],
      ["某天", "section"],
      ["草稿", "draft"],
      ["网页目录", "draft"],
      ["网页目录里的", "section"],
      ["不渲染目录里的", "section"],
    ]);
  });

  it("P-5 站点地址带子路径时（GitHub 项目页），页面文件不带这一段；取不到 baseURL 时首页的地址和 / 都试", () => {
    expect(basePathsOf('{"baseurl":"https://u.github.io/blog/"}')).toEqual(["/blog/"]);
    expect(basePathsOf('{"baseURL":"https://example.com/"}', [{ path: "", title: "", permalink: "https://example.com/zh/", draft: false, kind: "home" }])).toEqual(["/"]);
    expect(basePathsOf("不是 JSON", [{ path: "content/_index.md", title: "", permalink: "https://u.github.io/blog", draft: false, kind: "home" }])).toEqual([
      "/blog/",
      "/",
    ]);
    expect(basePathsOf("")).toEqual(["/"]);
    expect(pageFileFor("https://u.github.io/blog/docs/secret/", "/blog/")).toBe("docs/secret/index.html");
    expect(pageFileFor("https://example.com/docs/%E4%B8%AD%E6%96%87/")).toBe("docs/中文/index.html");
    expect(pageFileFor("https://example.com/docs/a.html")).toBe("docs/a.html");
    expect(pageFileFor("https://example.com/")).toBe("index.html");
    expect(pageFileFor("https://example.com/docs/c#/")).toBe("docs/c#/index.html");
    expect(urlForms("https://example.com/docs/%E4%B8%AD%E6%96%87/")).toEqual(["/docs/%E4%B8%AD%E6%96%87/", "/docs/中文/"]);
  });

  it("P-5 找到的按修改时间分「这次构建生成的」「以前留下的」；旧文件里也认标题（移动、改名以后再设私有）", async () => {
    const root = await tempDir("deploy");
    const moved = draft({ path: "content/docs/inbox/diary.md", title: "我的日记", permalink: "https://example.com/docs/inbox/diary/" });
    await writeFiles(root, {
      "docs/private/index.html": "旧页面",
      "docs/golang/diary/index.html": "<html><head><title>我的日记 | 站点</title></head></html>",
      "en.search-data.min.old.json": JSON.stringify([{ href: "/docs/private/" }, { title: "我的日记", href: "/docs/golang/diary/" }]),
      "search-data.v8.js": "var data = [{'href': '/docs/private/'}]",
      "docs/public/index.html": "公开的页面，正文里提到了我的日记",
      "tags/x/index.xml": "<rss><item><title>我的日记</title></item></rss>",
    });
    await age(root, ["docs/private/index.html", "docs/golang/diary/index.html", "en.search-data.min.old.json", "search-data.v8.js", "tags/x/index.xml"]);
    const builtAfter = Date.now() - 60_000;
    const check = await checkPrivate({ deployRoot: root, pages: [draft(PRIVATE), moved], builtAfter });
    expect(check.total).toBe(2);
    expect(check.findings.map((finding) => [finding.title, finding.files.map((file) => `${file.file}:${file.type}:${file.fresh}`)])).toEqual([
      ["私有文章", ["docs/private/index.html:page:false", "en.search-data.min.old.json:search:false", "search-data.v8.js:search:false"]],
      ["我的日记", ["docs/golang/diary/index.html:page:false", "en.search-data.min.old.json:search:false", "tags/x/index.xml:page:false"]],
    ]);
    // 这次构建生成的公开页面只按地址认，正文里提到标题不算
    expect(staleFiles(check)).not.toContain("docs/public/index.html");

    await expect(deleteStaleFiles(check, ["docs/public/index.html"])).rejects.toThrow(/不是私有检查找到的旧文件/);
    expect(await deleteStaleFiles(check, staleFiles(check))).toEqual(staleFiles(check));
    await expect(fs.stat(path.join(root, "docs", "golang", "diary", "index.html"))).rejects.toThrow();
    expect(await fs.readFile(path.join(root, "docs", "public", "index.html"), "utf8")).toContain("公开的页面");
  });

  it("P-5 旧文件里认标题要有边界：「Go」不算「Go 并发」，导航里的同名链接、搜索数据的 section 也不算", async () => {
    const root = await tempDir("deploy");
    const go = draft({ path: "content/docs/go.md", title: "Go", permalink: "https://example.com/docs/go/" });
    const about = draft({ path: "content/docs/about.md", title: "关于", permalink: "https://example.com/docs/about/" });
    await writeFiles(root, {
      "docs/go-concurrency/index.html": "<html><head><title>Go 并发 | 站点</title></head><body><a href=/x/>关于</a></body></html>",
      "old.search-data.json": JSON.stringify([{ title: "并发", section: "Go", href: "/docs/go-concurrency/" }]),
      "docs/old-go/index.html": "<html><head><title>Go | 站点</title></head></html>",
    });
    await age(root, ["docs/go-concurrency/index.html", "old.search-data.json", "docs/old-go/index.html"]);
    const check = await checkPrivate({ deployRoot: root, pages: [go, about], builtAfter: Date.now() - 60_000 });
    expect(check.findings.map((finding) => [finding.title, finding.files.map((file) => file.file)])).toEqual([["Go", ["docs/old-go/index.html"]]]);
  });

  it("P-5 移动以后再设私有：按标题找到旧页面，再拿它原来的地址找只有它用过的旧标签页", async () => {
    const root = await tempDir("deploy");
    const moved = draft({ path: "content/docs/inbox/diary.md", title: "我的日记", permalink: "https://example.com/docs/inbox/diary/" });
    await writeFiles(root, {
      "docs/golang/diary/index.html": "<html><head><title>我的日记 | 站点</title></head></html>",
      "tags/心情/index.html": '<html><head><title>心情 | 站点</title></head><body><a href="/docs/golang/diary/">我的日记</a><p>摘要</p></body></html>',
      "tags/别的/index.html": '<html><head><title>别的 | 站点</title></head><body><a href="/docs/golang/other/">另一篇</a></body></html>',
    });
    await age(root, ["docs/golang/diary/index.html", "tags/心情/index.html", "tags/别的/index.html"]);
    const check = await checkPrivate({ deployRoot: root, pages: [moved], builtAfter: Date.now() - 60_000 });
    expect(check.findings[0]?.files.map((file) => file.file).sort()).toEqual(["docs/golang/diary/index.html", "tags/心情/index.html"]);

    // 旧的文章页已经删了、只剩标签页和它的 RSS：从 RSS 里标题对得上的那一条取出旧地址
    const onlyTags = await tempDir("deploy");
    await writeFiles(onlyTags, {
      "tags/心情/index.html": '<html><head><title>心情 | 站点</title></head><body><a href="/docs/golang/diary/">我的日记</a></body></html>',
      "tags/心情/index.xml": "<rss><item><title>我的日记</title><link>https://example.com/docs/golang/diary/</link></item></rss>",
    });
    await age(onlyTags, ["tags/心情/index.html", "tags/心情/index.xml"]);
    const again = await checkPrivate({ deployRoot: onlyTags, pages: [moved], builtAfter: Date.now() - 60_000 });
    expect(again.findings[0]?.files.map((file) => file.file).sort()).toEqual(["tags/心情/index.html", "tags/心情/index.xml"]);
  });

  it("P-5 静态文件目录按 hugo config 的 staticDir 找（可以是几个），再加上各个主题的 static/", async () => {
    const hugoRoot = await tempDir("hugo");
    await writeFiles(hugoRoot, { "themes/book/static/x.html": "x" });
    expect(await staticDirsOf(hugoRoot, '{"staticdir":["public-static","static"]}')).toEqual([
      path.join(hugoRoot, "public-static"),
      path.join(hugoRoot, "static"),
      path.join(hugoRoot, "themes", "book", "static"),
    ]);
    expect(await staticDirsOf(hugoRoot, '{"staticDir":"assets"}')).toEqual([path.join(hugoRoot, "assets"), path.join(hugoRoot, "themes", "book", "static")]);
    expect(await staticDirsOf(hugoRoot, "不是 JSON")).toEqual([path.join(hugoRoot, "static"), path.join(hugoRoot, "themes", "book", "static")]);
  });

  it("P-5 Hugo 工程 static/ 里来的文件（修改时间是原文件的）不当旧文件", async () => {
    const root = await tempDir("deploy");
    const hugoRoot = await tempDir("hugo");
    await writeFiles(hugoRoot, { "static/demo/index.html": "<title>私有文章</title>", "themes/book/static/x.html": "x" });
    await writeFiles(root, { "demo/index.html": "<title>私有文章</title>", "left/index.html": "<title>私有文章</title>" });
    await age(root, ["demo/index.html", "left/index.html"]);
    const staticDirs = await staticDirsOf(hugoRoot);
    expect(staticDirs).toEqual([path.join(hugoRoot, "static"), path.join(hugoRoot, "themes", "book", "static")]);
    const check = await checkPrivate({ deployRoot: root, pages: [draft(PRIVATE)], builtAfter: Date.now() - 60_000, staticDirs });
    expect(check.findings[0]?.files.map((file) => file.file)).toEqual(["left/index.html"]);
  });

  it("P-5 取不到 baseURL 的多语言站点（首页是 /zh/）：页面文件带着 zh/ 也能找到", async () => {
    const root = await tempDir("deploy");
    await writeFiles(root, { "zh/docs/a/index.html": "新页面" });
    const page = draft({ path: "content/docs/a.md", title: "甲", permalink: "https://example.com/zh/docs/a/" });
    const home = { path: "content/_index.md", title: "", permalink: "https://example.com/zh/", draft: false, kind: "home" };
    const check = await checkPrivate({ deployRoot: root, pages: [page], builtAfter: Date.now() - 60_000, basePaths: basePathsOf("", [home]) });
    expect(check.findings[0]?.files.map((file) => file.file)).toEqual(["zh/docs/a/index.html"]);
  });

  it("P-5 有这次构建生成的就不删旧文件", async () => {
    const root = await tempDir("deploy");
    await writeFiles(root, { "docs/private/index.html": "新页面" });
    const check = await checkPrivate({ deployRoot: root, pages: [draft(PRIVATE)], builtAfter: Date.now() - 60_000 });
    expect(check.findings[0]?.files[0]?.fresh).toBe(true);
    await expect(deleteStaleFiles(check, staleFiles(check))).rejects.toThrow(/删旧文件解决不了/);
  });
});

describe("P-4 一键发布（假 hugo）", () => {
  it("P-4 构建、私有检查通过、add、commit、push；提交信息带日期", async () => {
    const { publish, remote, deployRoot } = await setup();
    const job = await publish();
    expect(job.status).toBe("success");
    expect(job.message).toBe("发布完成：docs: update 2026-11-23");
    expect(job.stage).toBe("push");
    expect(remoteHeadMessage(remote)).toBe("docs: update 2026-11-23");
    expect(logText(job)).toEqual(expect.arrayContaining(["私有检查通过：1 篇私有文章都不在站点里", "$ git push"]));
    expect(logText(job).some((line) => line.startsWith("Total in 12 ms"))).toBe(true);
    // CSV、配置不进日志
    expect(logText(job).some((line) => line.startsWith("path,slug") || line.includes('"baseurl"'))).toBe(false);
    expect(git(deployRoot, "status", "--porcelain")).toBe("");
  });

  it("P-4 部署仓库没设远端分支、靠 push.default=current 推送：照常发布；不在分支上（分离的 HEAD）时动手前就失败", async () => {
    const { publish, remote, deployRoot } = await setup();
    git(deployRoot, "branch", "--unset-upstream");
    git(deployRoot, "config", "push.default", "current");
    const job = await publish();
    expect(job.status).toBe("success");
    expect(remoteHeadMessage(remote)).toBe("docs: update 2026-11-23");
    git(deployRoot, "checkout", "-q", "--detach");
    const detached = await publish();
    expect(detached).toMatchObject({ status: "failed", stage: null });
    expect(detached.message).toMatch(/部署仓库现在不在任何分支上/);
  });

  it("P-4 再发布一次没有改动：跳过提交，照常 push", async () => {
    const { publish } = await setup();
    await publish();
    const job = await publish();
    expect(job).toMatchObject({ status: "success", message: "发布完成：无改动需要提交，已执行构建与 git push", skipped: ["commit"] });
    expect(logText(job)).toContain("暂存区没有改动，跳过 git commit");
  });

  it("P-5 构建命令带 -D：不构建，直接不通过", async () => {
    const { publish, hugo, deployRoot } = await setup();
    const job = await publish(`"${hugo}" -D=true`);
    expect(job).toMatchObject({ status: "failed", stage: null, message: "构建命令会把私有文章构建进站点" });
    await expect(fs.stat(path.join(deployRoot, "index.html"))).rejects.toThrow();
  });

  it("P-5 Hugo 配置开了构建草稿：这次构建生成了私有页面，失败，不提交不推送", async () => {
    const { publish, remote } = await setup();
    process.env.FAKE_HUGO_BUILD_DRAFTS = "1";
    const job = await publish();
    expect(job.status).toBe("failed");
    expect(job.message).toBe("1 篇私有文章还在部署仓库里，已中止发布");
    expect(job.stage).toBe("check");
    expect(job.result.privateCheck?.findings[0]?.files.every((file) => file.fresh)).toBe(true);
    expect(remoteHeadMessage(remote)).toBe("init");
  });

  it("P-5 私有目录里没写 draft 的文章：Hugo 照样生成了它的页面，失败，标出是因为在私有目录里", async () => {
    const section = { path: "content/docs/日记/_index.md", title: "日记", permalink: "https://example.com/docs/日记/" };
    const { publish, remote } = await setup([section]);
    process.env.FAKE_HUGO_PAGES = JSON.stringify([
      { path: "content/docs/日记/a.md", title: "某天的日记", permalink: "https://example.com/docs/%E6%97%A5%E8%AE%B0/a/" },
      { path: "content/docs/public.md", title: "公开文章", permalink: "https://example.com/docs/public/" },
    ]);
    const job = await publish();
    expect(job.status).toBe("failed");
    const findings = job.result.privateCheck?.findings ?? [];
    expect(findings.map((finding) => [finding.title, finding.reason, finding.files.map((file) => file.fresh)])).toEqual([
      ["某天的日记", "section", [true, true]],
    ]);
    expect(remoteHeadMessage(remote)).toBe("init");
  });

  it("P-5 以前发布过、后来改成私有：找出旧页面和旧搜索数据，删掉后重新发布通过", async () => {
    const { publish, deployRoot, remote } = await setup([PRIVATE], {
      "README.md": "部署仓库\n",
      "docs/private/index.html": "<html>以前公开时的页面</html>",
      "en.search-data.min.old.json": JSON.stringify([{ href: "/docs/private/", title: "私有文章" }]),
    });
    await age(deployRoot, ["docs/private/index.html", "en.search-data.min.old.json"]);
    const failed = await publish();
    expect(failed.status).toBe("failed");
    const check = failed.result.privateCheck;
    expect(check && staleFiles(check)).toEqual(["docs/private/index.html", "en.search-data.min.old.json"]);
    expect(logText(failed)).toContain("私有文章：docs/private/index.html（以前留下的）");
    expect(remoteHeadMessage(remote)).toBe("init");

    if (!check) throw new Error("没有私有检查的结果");
    await deleteStaleFiles(check, staleFiles(check));
    const again = await publish();
    expect(again.status).toBe("success");
    expect(git(remote, "ls-tree", "-r", "--name-only", "main")).not.toContain("docs/private/index.html");
  });

  it("P-5 站点地址带子路径：页面文件按去掉子路径的位置找", async () => {
    const { publish, deployRoot } = await setup([{ ...PRIVATE, permalink: "https://u.github.io/blog/docs/private/" }], {
      "README.md": "部署仓库\n",
      "docs/private/index.html": "<html>以前公开时的页面</html>",
    });
    process.env.FAKE_HUGO_BASEURL = "https://u.github.io/blog/";
    process.env.FAKE_HUGO_PAGES = JSON.stringify([{ path: "content/docs/public.md", title: "公开文章", permalink: "https://u.github.io/blog/docs/public/" }]);
    await age(deployRoot, ["docs/private/index.html"]);
    const job = await publish();
    expect(job.status).toBe("failed");
    expect(job.result.privateCheck && staleFiles(job.result.privateCheck)).toEqual(["docs/private/index.html"]);
  });

  it("P-4 构建失败：消息里带构建命令和它的错误输出", async () => {
    const { publish, hugo } = await setup();
    const job = await publish(`"${hugo}" --fail`);
    expect(job).toMatchObject({ status: "failed", stage: "build" });
    expect(job.message).toBe(`"${hugo}" --fail 执行失败：Error: 构建失败了`);
  });

  it("P-4 没设置 Hugo 工程、部署仓库不是 git 仓库：失败并说明缺哪项", async () => {
    const deployRoot = await tempDir("deploy");
    const noHugo = await runJob("publish", (context) => runPublish(context, { hugoRoot: "", deployRoot, buildCommand: "hugo" }));
    expect(noHugo).toMatchObject({ status: "failed", message: "没有设置 Hugo 工程，请先在设置里选择" });
    const hugoRoot = await tempDir("hugo");
    const notRepo = await runJob("publish", (context) => runPublish(context, { hugoRoot, deployRoot, buildCommand: "hugo" }));
    expect(notRepo).toMatchObject({ status: "failed", message: `部署仓库不是 git 仓库：${deployRoot}` });
    const noDeploy = await runJob("publish", (context) => runPublish(context, { hugoRoot, deployRoot: "", buildCommand: "hugo" }));
    expect(noDeploy).toMatchObject({ status: "failed", message: "没有设置部署仓库，请先在设置里选择" });
  });
});
