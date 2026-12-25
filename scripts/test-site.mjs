// WEB-01。仅在新建的临时目录内构建合成样本，不调用发布任务或读取用户的 Hugo 工程。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium, expect } from "@playwright/test";
import { FAVORITES_TEXT } from "../packages/app/e2e/readingSample.ts";
import { SKILL_SAMPLE } from "../packages/app/e2e/skillSample.ts";
import { RESOURCE_SAMPLE } from "../packages/app/e2e/resourceSample.ts";
import { siteInputs } from "../packages/core/src/site/collection.ts";
import { checkOutput, publicPlan } from "../packages/core/src/site/output.ts";
import { buildSite } from "./build-site.mjs";

const source = await mkdtemp(path.join(os.tmpdir(), "solobase-site-"));
const hugo = process.env.HUGO_BIN || "hugo";
const origin = "https://site.example.invalid";
const oss = "https://static.example.invalid/p.png?x-oss-process=image/resize,w_200";
const title = "Electron 应用打包与发布";
const examplePath = path.resolve(import.meta.dirname, "../themes/solobase/example.html");
const sample = {
  ...SKILL_SAMPLE, state: "archived", private: false, inherited: false, source: "PRIVATE_SOURCE", id: "PRIVATE_SKILL_ID",
  route: "skills/engineering/desktop/check", folders: ["工程", "桌面"],
  approved: ["scenario", "inputs", "result", "steps", "example"],
  files: [
    { approved: true, displayName: "检查清单", purpose: "逐项核对", path: "PRIVATE_PATH", content: "PRIVATE_SCRIPT" },
    { approved: false, displayName: "PRIVATE_FILE", purpose: "PRIVATE_USE" },
  ],
};
const other = {
  ...sample, id: "PRIVATE_OTHER", route: "skills/testing/desktop/another", folders: ["测试", "桌面"], title: "清点样本",
  approved: ["scenario", "steps"], files: [], skill: { ...sample.skill, example: "PRIVATE_EXAMPLE" },
};
const columns = '{{% columns ratio="1:2" %}}\n- 左列\n  - 嵌套\n- 右列\n{{% /columns %}}';
const desktop = {
  project: "PRIVATE_PROJECT_NAME", evidence: ["PRIVATE_EVIDENCE"], conversation: "PRIVATE_DIALOG",
  receipt: "PRIVATE_RECEIPT", registration: "PRIVATE_MCP_KEY", origin: "PRIVATE_PROJECT_ORIGIN",
};
const articles = [
  { route: "docs", title: "知识库", body: "", section: true },
  { route: "docs/fav", title: "收藏", weight: 8, section: true, special: true,
    body: FAVORITES_TEXT.split("---\n\n")[1] },
  { route: "docs/demo", title: "示例目录", body: "", section: true, collapse: true },
  { ...desktop, state: "archived", route: "docs/demo/release", id: "PRIVATE_DOC", title, secret: "PRIVATE_MARK", body: [
    "## 核对安装包 {#verify}", "确认版本信息。", "[下一篇](../more.md)", columns,
    "![已核准的图片](assets/dot.png)",
    "#### 深层小节", "##### 第三级", "###### 第四级",
    "```js {filename=\"PRIVATE_FILE\"}\nconst test = 1;\n```",
    "```\n" + "long".repeat(260) + "\n```",
  ].join("\n\n") },
  { route: "docs/more", weight: 1, title: "进一步阅读", body: "# 进一步阅读\n\n## 说明\n\n## 说明" },
  { route: "docs/alpha", title: "阿", body: "# 原文\n\n![外链](" + oss + ")" },
  { route: "docs/one", title: "一", body: "同权重按文库顺序" },
  { route: "docs/hidden", title: "旧隐藏页", bookHidden: true, bookToc: false, bookSearchExclude: true, body: "## 隐藏标题\n\n旧版检索排除" },
  { route: "docs/chapter", title: "长篇图表", body: [
    "## 开头", "~~~mermaid\ngraph TD\n A[开始] --> B[结束]\n~~~", "$$\nE = mc^2\n$$", "行内 $x^2$ 公式。",
    "日志里的套接字 http://%2Fvar%2Frun%2Fdemo.sock/v1/status",
    "|列|值|\n|---|---|\n|测试|" + "long ".repeat(80) + "|",
    "~~~\n" + "wide".repeat(90) + "\n~~~", "过渡正文\n\n".repeat(32),
    "## 复核说明", "星际联调", "中间正文\n\n".repeat(32), "## 附录", "末尾正文\n\n".repeat(32),
  ].join("\n\n") },
  { route: "docs/guide", title: "专题", body: columns.replaceAll("% columns", "< columns").replaceAll("% /columns", "< /columns").replaceAll("%}}", ">}}"), section: true, special: true },
  { route: "docs/private_group", title: "PRIVATE_GROUP", body: "", section: true, private: true },
  { route: "docs/private_group/example", title: "PRIVATE_TITLE", body: "PRIVATE_CHILD" },
  { route: "docs/private_draft", title: "PRIVATE_DRAFT", body: "PRIVATE_ARTICLE", draft: true },
  { ...desktop, state: "draft", private: false, route: "docs/private_capture", id: "pending", title: "PRIVATE_TODO", body: "PRIVATE_CAPTURE" },
  { route: "docs/about", title: "关于", body: "# 我的简介\n\n联系方式", section: true },
  { route: "docs/开源项目收藏", title: "开源项目收藏", section: true,
    body: "- ### 阅读\n  - [PRIVATE_OLD](https://old.example.com)\n  - [项目](https://github.com/test/kit)\n- ### 工具库\n  - [工具](https://tool.example.com)" },
];

const { tool, agent, workflow, bookmark } = RESOURCE_SAMPLE;
const common = { ...desktop, state: "archived", private: false, inherited: false, folders: ["交付"], files: [] };
const drawing = {
  ...common, type: "tool", id: "PRIVATE_DRAW", title: tool.title, route: "tools/delivery/draw",
  files:[{approved:true,displayName:"tool.yaml",purpose:"PRIVATE_DEFINITION"}],
  fields: { ...tool, kind: "url", url: "https://drawnix.com/", sourceUrl: "https://github.com/plait-board/drawnix" },
  approved: ["purpose", "url", "platform", "usage", "output", "sourceUrl"],
};
const binary = {
  ...drawing, id: "PRIVATE_BINARY", title: "核验程序", route: "tools/delivery/check", files: sample.files, added: 1723456789123,
  fields: { ...tool, kind: "file", url: "file:///PRIVATE_EXE", purpose: "校验程序文件", usage: "C++ 与 fmt.Println 示例", args: "PRIVATE_ARG" },
};
const reviewer = {
  ...common, type: "agent", id: "PRIVATE_AGENT", route: "agents/delivery/review", title: agent.title,
  fields: { ...agent, permissions: ["PRIVATE_GRANT"], capabilities: ["阅读变更说明", tool.title] }, approved: ["role", "dependencies", "example"],
};
const release = {
  ...common, type: "workflow", id: "PRIVATE_FLOW", title: workflow.title, route: "workflows/delivery/release",
  fields: { ...workflow, steps: workflow.steps.map((step, i) => ({ ...step, executor: i ? null : reviewer, args: "PRIVATE_INPUT" })) },
  approved: ["goal", "input", "steps"],
};
const project = {
  ...common, type: "bookmark", id: "PRIVATE_BOOKMARK", route: "bookmarks/delivery/diagram", savedAt: "PRIVATE_TIME",
  fields: { ...bookmark, title:"Diagram", note: "PRIVATE_NOTE" },
  approved: ["description", "url", "stars", "forks", "language", "license", "pushedAt", "fetchedAt"],
};
const second = { ...project, id: "PRIVATE_OTHER_CARD", route: "bookmarks/delivery/code",
  fields: { ...bookmark, title:"Code", name: "example/code", url: "https://github.com/example/code", description:"整理常见的开发工具与代码示例。", stars: 789, pushedAt: "2024-01-01T00:00:00Z" } };
const pending = { ...project, id: "PRIVATE_PENDING_CARD", route: "bookmarks/delivery/import",
  fields: { ...bookmark, title:"Import", name: "example/import", url: "https://github.com/example/import", description:"将旧系统中的文档批量导入新的资料库。",stars: 0, forks: 0, pushedAt: "", fetchedAt: "" } };
const reading = { ...project, id: "PRIVATE_READING", route: "bookmarks/delivery/book", added: 1723456789123,
  fields: { ...bookmark, kind: "link", title: "读物", name: "reading.example.com", url: "https://reading.example.com/book.pdf",
    description: "学习离线绘制技术插图", license: "PRIVATE_LICENSE", note: "PRIVATE_NOTE" } };
const ref = { type: "article", id: articles[3].id };

async function prepare(source, withdraw, after) {
  await buildSite(source);
  await writeFile(path.join(source, "content/_index.md"), "## 原有首页 {#original}");
  await mkdir(path.join(source, "assets/public/docs/demo/assets"), { recursive: true });
  await writeFile(path.join(source, "assets/public/docs/demo/assets/dot.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const skills = [
    { ...desktop, ...sample, inherited: withdraw }, { ...other, private: withdraw },
    { ...sample, private: true, route: "skills/private_skill", folders: [], title: "PRIVATE_SKILL" },
    { ...sample, inherited: true, route: "skills/private_parent", folders: [], title: "PRIVATE_PARENT" },
    { ...sample, state: "draft", route: "skills/private_inbox", folders: [], title: "PRIVATE_INBOX" },
  ];
  const resources = [drawing, binary, reviewer, release, project, second, pending, reading].map(value => ({ ...value, private: withdraw }));
  for (const item of [drawing, reviewer, release]) {
    resources.push({ ...item, id: item.id + "_DRAFT", state: "draft", title: "PRIVATE_CAPTURE", route: item.route + "-pending" });
  }
  const input = {
    articles: articles.map(item => withdraw && ["docs/about", "docs/开源项目收藏"].includes(item.route) ? { ...item, private: true } : item),
    skills, resources,
    aliases: [{ target: drawing, route: "tools/old-drawing", approved: true },
      { target: { type: "article", id: "pending" }, route: "docs/private_previous", approved: true }],
    links: [
      { from: ref, to: binary, kind: "body", approved: true },
      { from: ref, to: reviewer, kind: "manual", approved: true, reason: "PRIVATE_REASON" },
      { from: binary, to: { type: "skill", id: sample.id }, kind: "dependency", approved: true },
      { from: reviewer, to: drawing, kind: "dependency", approved: true },
      { from: reviewer, to: drawing, kind: "manual", approved: true, reason: "PRIVATE_MANUAL" },
      { from: release, to: reviewer, kind: "dependency", approved: true },
      { from: project, to: release, kind: "body", approved: true },
      { from: reviewer, to: release, kind: "source", approved: true },
    ],
  };
  // PROJ-04～06、RUN-01～06。使用前后，所有公开页面、目录与别名的输入应逐项相同。
  const used = item => ({ ...item, installations: ["PRIVATE_INSTALLATION"], args: "PRIVATE_RUN_ARGS",
    memory: { text: "PRIVATE_MEMORY_TEXT", review: "PRIVATE_MEMORY_REVIEW", use: "PRIVATE_MEMORY_USE" },
    projectAssets: ["PRIVATE_PROJECT_ASSET"], projectEntry: "PRIVATE_PROJECT_ENTRY",
    log: "PRIVATE_RUN_LOG", result: "PRIVATE_RUN_OUTPUT", script: "PRIVATE_SCRIPT_BYTES" });
  const batch = siteInputs(after ? { ...input, articles:input.articles.map(used), skills:skills.map(used),
    resources:resources.map(used) } : input);
  if (after) assert.deepEqual(batch, siteInputs(input));
  // 旧文章的代码块文件名由 Hextra 渲染钩子去除，另查构建产物。
  assert.doesNotMatch(JSON.stringify(batch), /private_(?!file\b)|\.solobase/i);
  for (const [file, body] of Object.entries(batch)) {
    const output = path.join(source, "content", file);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, body);
  }
  const image = "docs/demo/assets/dot.png";
  return publicPlan({ "_index.md": "{}", ...batch }, {
    [image]: (await readFile(path.join(source, "assets/public", image))).toString("base64"),
  }, JSON.parse(await readFile(path.join(source,"manifest.json"),"utf8")).files);
}

async function inspect(output, withdraw) {
  const manifest = {};
  for (const file of await readdir(output, { recursive: true, withFileTypes: true })) {
    if (!file.isFile()) continue;
    assert.match(file.name, /^(index|404)\.html$|^search\.[a-f0-9]+\.json$|\.(css|js|svg|png)$/);
    const name = path.join(file.parentPath, file.name);
    assert.doesNotMatch(path.relative(output, name), /^(?:projects|inbox|mcp|install|runs)[\\/]/i);
    const bytes = await readFile(name);
    manifest[path.relative(output, name).split(path.sep).join("/")] = createHash("sha256").update(bytes).digest("hex");
    const text = path.relative(output, name) + "\n" + bytes.toString("utf8");
    assert.doesNotMatch(text, /新建子目录|删除目录|重命名目录|保留资源并移至上级|连同内容一起删除|library\.changeFolder|section\.remove/);
    assert.doesNotMatch(text, /AI 获取用途|刷新收藏|刷新工具库|待刷新|只补缺失|留在收集箱|个人备注|拖到目录|1723456789123|old\.example\.com/);
    assert.doesNotMatch(text, /移除本机项目|移除项目|解除项目绑定|部署并启动|AI 生成中文名和用途|安装到项目|在项目启用|安装已有资源|试用 Agent|使用 Skill|准备运行|确认生成|runs\.(?:step|save|append)|install\.confirm/);
    assert.doesNotMatch(text, /private_|capture_asset|get_capture_status|\.solobase|收集箱|本机项目|window\.electron|file:\/\/|resources\.GetRemote|href="[^"]*SKILL\.md/i);
    if (withdraw) assert.doesNotMatch(text, /skills[\\/](engineering|testing)|清点样本|安装包和版本清单|逐项核对|核验程序|发布复核员|old-drawing|example\/diagram|核对交付记录|关于本站|我的简介|其他链接|reading\.example\.com/);
  }
  if (withdraw) {
    for (const section of ["skills", "tools", "agents", "workflows", "bookmarks"]) {
      assert.match(await readFile(path.join(output, section + "/index.html"), "utf8"), /暂无公开内容/);
    }
  }
  return manifest;
}

async function visitResources(page, root, js) {
  await page.goto(root + "docs/demo/release/");
  await page.locator("#outline .sb-relations a").click({ timeout: 3000 });
  await expect(page).toHaveURL(root + binary.route + "/");
  await expect(page.locator("main")).toContainText(binary.fields.purpose);
  await expect(page.locator("main a[download], main button, main a[href^=http]")).toHaveCount(0);
  await expect(page.locator(".sb-skill-tabs")).toHaveCount(0);
  await expect(page.locator("#files dt")).toHaveText(["检查清单"]);
  await expect(page.locator("#relations")).toBeVisible();
  await expect(page.locator('#relations a[href$="/docs/demo/release/"]')).toHaveText("被引用 · " + title);
  await page.locator(`#relations a[href$="/${sample.route}/"]`).click();
  await expect(page).toHaveURL(root + sample.route + "/");
  await page.goto(root + "tools/");
  const names = page.locator(".sb-bookmark-title");
  await expect(names).toHaveText([tool.title, binary.title]);
  await expect(page.locator(".sb-card-total")).toHaveText("2");
  await expect(page.locator(".sb-bookmark-link")).toHaveCount(1);
  await expect(page.locator(".sb-bookmark-link")).toHaveAttribute("href", drawing.fields.url);
  await expect(page.locator(".sb-bookmark p")).toHaveText([tool.purpose, binary.fields.purpose]);
  await expect(page.locator(".sb-card-head .sb-card-icon svg")).toHaveCount(2);
  if (js) {
    const sort = page.getByRole("combobox", { name: "排序" });
    await expect(sort.locator("option")).toHaveText(["默认排序","名称排序","最近添加"]);
    await sort.selectOption("recent");
    await expect(names).toHaveText([binary.title, tool.title]);
    await sort.selectOption("saved");
    if (process.env.SITE_SHOTS && root === origin + "/") {
      await page.screenshot({ path:path.join(process.env.SITE_SHOTS,"tools.png") });
    }
  }
  const area = await page.locator(".sb-bookmark p").first().boundingBox();
  await page.mouse.click(area.x + 10, area.y + 10);
  await expect(page).toHaveURL(root + drawing.route + "/");
  await page.goto(root + "bookmarks/");
  const saved = ["Diagram","Code","Import","读物"];
  await expect(names).toHaveText(saved);
  await expect(page.locator(".sb-card-total")).toHaveText("4");
  await expect(page.locator(".sb-gallery header small")).toHaveText("3 个仓库 · 1 个阅读链接");
  await expect(page.locator(".sb-card-source").first()).toHaveText(bookmark.name);
  await expect(page.locator(".sb-bookmark").last()).toContainText("PDF");
  await expect(page.locator(".sb-card-stars")).toHaveCount(2);
  await expect(page.locator(".sb-bookmark-link").last()).toHaveAttribute("href", reading.fields.url);
  await names.last().click();
  await expect(page.locator("main")).toContainText(reading.fields.description);
  await expect(page.locator("main")).not.toContainText(/Star|Fork|最近推送|仓库数据/);
  await page.goto(root + pending.route + "/");
  await expect(page.locator("main")).not.toContainText(/待刷新|Star|Fork/);
  await expect(page.locator("#content time")).toHaveCount(0);
  await page.goto(root + "bookmarks/");
  await page.locator(".sb-tree summary a").first().click();
  await expect(page.locator("main h1")).toHaveText("交付");
  await expect(names).toHaveText(saved);
  await page.getByRole("link", { name: "全部收藏", exact: true }).click();
  await expect(page).toHaveURL(root + "bookmarks/");
  await expect(page.locator(".sb-bookmark").first()).toContainText(String(bookmark.stars));
  await expect(page.locator(".sb-bookmark-link").first()).toHaveAttribute("href", bookmark.url);
  if (js) {
    if (process.env.SITE_SHOTS && root === origin + "/") {
      await page.screenshot({ path: path.join(process.env.SITE_SHOTS, "bookmarks.png") });
    }
    const sort = page.getByRole("combobox", { name: "排序" });
    await sort.selectOption("stars");
    await expect(names).toHaveText(["Code","Diagram","Import","读物"]);
    await sort.selectOption("pushedAt");
    await expect(names).toHaveText(saved);
    await sort.selectOption("name");
    await expect(names).toHaveText(["读物","Code","Diagram","Import"]);
    await sort.selectOption("recent");
    await expect(names).toHaveText(["读物","Diagram","Code","Import"]);
    await sort.selectOption("saved");
    await page.setViewportSize({ width: 360, height: 864 });
    assert.equal(await page.locator("html").evaluate(element => element.scrollWidth), 360);
    if (process.env.SITE_SHOTS && root === origin + "/") {
      await page.screenshot({ path:path.join(process.env.SITE_SHOTS,"mobile-bookmarks.png") });
    }
    await page.setViewportSize({ width: 1440, height: 940 });
  }
  await names.first().click();
  await expect(page.locator(".sb-tree details[open]")).toHaveCount(1);
  await expect(page.locator("main")).toContainText(bookmark.license);
  await expect(page.locator("main h2 time")).toHaveAttribute("datetime", bookmark.fetchedAt);
  if (js && process.env.SITE_SHOTS && root === origin + "/") {
    await page.screenshot({ path:path.join(process.env.SITE_SHOTS,"bookmark-detail.png") });
  }
  await page.locator(".sb-relations a").click();
  await expect(page).toHaveURL(root + release.route + "/");
  await expect(page.locator(".sb-skill-tabs a")).toHaveText(["流程步骤", "组成文件", "关联资源"]);
  await expect(page.locator("#usage summary")).toHaveText(workflow.steps.map(item => item.action));
  await expect(page.locator(`#usage a[href$="/${reviewer.route}/"]`)).toHaveText(agent.title);
  await expect(page.locator("#usage details").last()).toContainText("人工确认");
  await expect(page.locator("#usage details").last()).toContainText(workflow.steps[0].output);
  await page.locator('.sb-skill-tabs a[href="#relations"]').click();
  await page.locator(`#relations a[href$="/${reviewer.route}/"]`).click();
  await expect(page).toHaveURL(root + reviewer.route + "/");
  await expect(page.locator(".sb-skill-tabs a")).toHaveText(["角色说明", "组成文件", "关联资源"]);
  await expect(page.locator("#usage")).toContainText("阅读变更说明");
  await expect(page.locator(`#usage a[href$="/${drawing.route}/"]`)).toHaveText(tool.title);
  await page.locator('.sb-skill-tabs a[href="#relations"]').click();
  await expect(page.locator("#relations a")).toHaveCount(2);
  await expect(page.locator(`#relations a[href$="/${release.route}/"]`)).toHaveText("被使用 · " + release.title);
  await page.locator(`#relations a[href$="/${drawing.route}/"]`).click();
  await expect(page).toHaveURL(root + drawing.route + "/");
  await expect(page.locator("#usage dt")).toHaveText(["所在目录","网址", "用途", "适用平台", "使用方法", "输出示例", "来源"]);
  await expect(page.locator("#usage a")).toHaveText([drawing.fields.url, drawing.fields.sourceUrl]);
  await expect(page.locator("#usage a").first()).toHaveAttribute("href", drawing.fields.url);
  await expect(page.locator("#usage a").last()).toHaveAttribute("href", drawing.fields.sourceUrl);
  await expect(page.locator(".sb-skill-tabs a")).toHaveCount(0);
  await expect(page.locator('a[href="#files"], section#files')).toHaveCount(0);
  await page.goto(root + "tools/old-drawing/#files");
  await expect(page).toHaveURL(root + (js ? drawing.route : "tools/old-drawing") + "/#files");
  await expect(page.locator("#files")).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", root + drawing.route + "/");
  if (!js) return;
  await page.goto(root + "search/");
  const search = page.getByRole("searchbox", { name: "搜索公开资料" });
  await search.evaluate(element => {
    element.value = "协作绘图";
    element.dispatchEvent(new Event("input"));
    element.dispatchEvent(new Event("input"));
  });
  await expect(page.locator("main a[href$='/diagram/']")).toBeVisible();
  await search.fill("技术插图");
  await expect(page.locator("main a[href$='/book/']")).toBeVisible();
  await search.fill("PRIVATE_NOTE");
  await expect(page.locator("#search-hits")).toHaveText("没有匹配的公开资料");
  await search.fill("核对交付记录");
  await expect(page.locator("main a[href$='/release/']")).toBeVisible();
  for (const keyword of ["fmt.Println", "C++", "检查清单"]) {
    await search.fill(keyword);
    await expect(page.locator("main a[href*='/tools/delivery/check/']")).toBeVisible();
  }
  await search.fill("核对安装包");
  await page.locator("main a[href$='#verify']").click({ timeout: 3000 });
  await expect(page).toHaveURL(root + "docs/demo/release/#verify");
}

async function visitSkill(page, root, javaScriptEnabled) {
  await page.goto(root);
  await expect(page.locator('.sb-recommend[href*="/skills/"] b')).toHaveText(/核对安装包|清点样本/);
  await page.locator('.sb-card[data-library="skills"]').click();
  for (const name of [...sample.folders, sample.title]) {
    await page.locator("main").getByRole("link", { name, exact: true }).click();
  }
  await expect(page).toHaveURL(root + sample.route + "/");
  await expect(page.locator(".sb-tree details[open]")).toHaveCount(2);
  // WS-07 原生目录在有无脚本时都应保留用户手动收起的分支。
  const heading = title => page.locator(".sb-tree summary").filter({has:page.getByRole("link",{name:title,exact:true})});
  const toggle = title => heading(title).click({position:{x:5,y:15}});
  await toggle(sample.folders[0]);
  await toggle(other.folders[0]);
  await expect(page.locator(".sb-tree [aria-current=page]")).toBeHidden();
  await expect(page.locator(".sb-tree summary:visible")).toContainText([other.folders[1]]);
  await toggle(other.folders[0]);
  await toggle(sample.folders[0]);
  await expect(page.locator(".sb-tree [aria-current=page]")).toBeVisible();
  await expect(page.locator(".sb-tree [aria-current=page]")).toHaveText(sample.title);
  await expect(page.locator(".sb-tree [aria-current=page]")).toHaveCSS("min-height", "35px");
  await expect(page.locator(".sb-skill h1")).toHaveCSS("font-size", "27px");
  const tabs = page.locator(".sb-skill-tabs a");
  await expect(tabs).toHaveText(["使用说明", "组成文件", "关联资源"]);
  await expect(page.locator("#usage h2")).toHaveText(["适用场景", "需要提供", "预期结果", "操作步骤", "输出示例"]);
  const { scenario, inputs, result, steps, example } = sample.skill;
  await expect(page.locator("#usage p")).toHaveText([scenario, inputs, result, example]);
  await expect(page.locator("#usage li")).toHaveText(steps);
  await expect(page.locator("main button,main [download],main input")).toHaveCount(0);
  if (process.env.SITE_SHOTS && javaScriptEnabled && root === origin + "/") {
    await page.screenshot({ path: path.join(process.env.SITE_SHOTS, "skill.png") });
  }
  if (!javaScriptEnabled) await expect(page.locator(".sb-skill-panel:visible")).toHaveCount(3);
  await tabs.nth(1).press("Enter");
  await expect(page).toHaveURL(root + sample.route + "/#files");
  await page.reload();
  await expect(page.locator("#files dt")).toHaveText(["检查清单"]);
  await expect(page.locator("#files dd")).toHaveText(["逐项核对"]);
  await expect(page.locator("#files")).toBeVisible();
  await tabs.last().click();
  await expect(page.locator(`#relations a[href$="/${binary.route}/"]`)).toHaveText("被使用 · " + binary.title);
  await page.goBack();
  await expect(page.locator("#files")).toBeVisible();
  if (javaScriptEnabled) {
    await expect(page.locator("#usage")).toBeHidden();
    await expect(page.locator(".sb-skill-tabs [aria-current=page]")).toHaveText("组成文件");
    for (const width of [1440, 1024, 900, 899, 390]) {
      await page.setViewportSize({ width, height: 864 });
      assert.equal(await page.locator("html").evaluate(element => element.scrollWidth), width);
    }
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.locator("#filter").fill(other.folders[0]);
    await expect(page.locator(".sb-tree a:visible")).toHaveText([...other.folders, other.title]);
    await page.locator("#filter").fill(other.title);
    await expect(page.locator(".sb-tree a:visible")).toHaveText([...other.folders, other.title]);
    await page.locator(".sb-tree a:visible").last().click();
  } else await page.goto(root + other.route + "/");
  await expect(page.locator("#usage h2")).toHaveText(["适用场景", "操作步骤"]);
  await tabs.nth(1).click();
  await expect(page.locator("#files")).toContainText("暂无组成文件");
  if (javaScriptEnabled) {
    await page.getByRole("button", { name: "本库检索" }).click();
    await page.locator(".hextra-search-input").fill(inputs);
    await page.locator('dialog a[href$="/check/"]').first().click({ timeout: 5000 });
    await expect(page).toHaveURL(root + sample.route + "/");
    await expect(page.locator("#usage")).toBeVisible();
  }
}

// WS-07、WEB-01。触屏可交替使用左侧菜单和右侧大纲，选完内容回到阅读位置。
async function phone(page, shots) {
  await expect(page.locator(".sb-bar nav")).toHaveText(/长篇图表/);
  await expect(page.locator("article")).toContainText("http://%2Fvar%2Frun%2Fdemo.sock/v1/status");
  await expect(page.locator('a[href*="demo.sock"]')).toHaveCount(0);
  await expect(page.locator(".sb-bar nav a:visible")).toHaveCount(0);
  for (const pane of ["primary", "directory", "outline"]) {
    await page.locator('[aria-controls="' + pane + '"]').click();
    await expect(page.locator("#" + pane)).toBeVisible();
    await expect(page.locator(".sb-pane:visible")).toHaveCount(1);
  }
  await expect(page.locator("#outline [aria-current]")).toHaveText("复核说明");
  if (shots) await page.screenshot({ path: path.join(shots, "mobile-outline.png") });
  await page.keyboard.press("Escape");
  await expect(page.locator('[aria-controls="outline"]')).toBeFocused();
  if (shots) {
    await page.locator('[aria-controls="outline"]').click();
    await page.locator("#outline nav a").first().click();
    await expect(page.locator("#outline")).toBeHidden();
    await page.screenshot({ path: path.join(shots, "mobile-reading.png") });
  }
}

// RES-06、FIND-01、WEB-01。正文、宽表和图例在无脚本时也能阅读。
async function visitReading(page, root, js) {
  await page.goto(root + "docs/alpha/");
  await expect(page.locator("article img")).toHaveAttribute("src", oss);
  await page.goto(root + "docs/chapter/");
  await expect(page.locator("article math")).toHaveCount(2);
  await expect(page.locator("article img").first()).toHaveAttribute("src", /^data:image\/svg\+xml;base64,/);
  await expect.poll(() => page.locator("article img").first().evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  const titles = await page.locator(".sb-tree a").allTextContents();
  const rows = titles.map(s => s.trim());
  assert(!rows.includes("旧隐藏页"));
  assert(rows.indexOf("一") >= 0 && rows.indexOf("一") < rows.indexOf("阿"));
  await page.goto(root + "docs/hidden/");
  await expect(page.locator("article h2")).toHaveText("隐藏标题");
  await expect(page.locator("#outline nav")).toHaveCount(0);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(root + "docs/chapter/#复核说明");
    assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), width);
    if (js) await phone(page, width === 390 && root === origin + "/" && process.env.SITE_SHOTS);
    if (width === 320) {
      for (const route of ["", "bookmarks/", "tools/", "docs/about/", "docs/开源项目收藏/", ...[sample, reviewer, release, drawing, binary, project,reading].map(p => p.route + "/")]) {
        await page.goto(root + route);
        assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), width, route);
      }
    }
    await page.goto(root);
  }
  await page.setViewportSize({ width: 1440, height: 940 });
  if (!js) return;
  await page.goto(root + "docs/chapter/");
  await page.locator("article h2").last().evaluate(el => el.scrollIntoView());
  await expect(page.locator("#outline [aria-current]")).toHaveText("附录");
  await expect.poll(() => page.locator("progress").evaluate(el => el.position)).toBeGreaterThan(0.5);
  await page.goto(root + "search/");
  const query = page.getByRole("searchbox", { name: "搜索公开资料" });
  await query.fill("旧版检索排除");
  await expect(page.locator("#search-hits")).toHaveText("没有匹配的公开资料");
  await query.fill("星际联调");
  await page.locator("#search-hits a").click({ timeout: 3000 });
  assert.equal(decodeURIComponent(new URL(page.url()).hash), "#复核说明");
  await expect(page.locator("#outline [aria-current]")).toHaveText("复核说明");
  await page.keyboard.press("Control+k");
  await page.locator(".hextra-search-input").fill("星际联调");
  await expect(page.locator("dialog a").first()).toHaveAttribute("href", /#复核说明$/);
}

// PUB-02 示例来自真实主题的合成站点。只截取静态正文和导航，CSS 始终由打包入口取当前版本。
async function checkExample(page, output) {
  const html = await page.locator("body").evaluate(element => {
    const body = element.cloneNode(true);
    body.querySelectorAll("button,input,progress,dialog,script,img,.sb-shade,.hextra-code-block,.sb-catalog,.sb-pager,body > a").forEach(el => el.remove());
    body.querySelectorAll("a").forEach(a => a.removeAttribute("href"));
    return body.innerHTML.trim().replace(/\s+/g, " ").replaceAll("> <", ">\n<") + "\n";
  });
  assert.doesNotMatch(html, /<(?:script|iframe|style)|\s(?:href|src|on\w+)=/i);
  if (process.argv.includes("--write-example")) return writeFile(examplePath, html);
  assert.equal((await readFile(examplePath, "utf8")).replaceAll("\r\n", "\n"), html, "请在合成测试通过后用 --write-example 更新版式");
  const preview = (await readFile(path.join(output, "../example.html"), "utf8")).replaceAll("\r\n", "\n");
  assert(preview.includes(html) && preview.includes("default-src 'none'") && preview.includes(".sb-nav"));
}

async function visit(browser, output, base, javaScriptEnabled) {
  const page = await browser.newPage({ javaScriptEnabled, viewport: { width: 1440, height: 940 } });
  const errors = [];
  let failSearch = false;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.href === oss) return route.fulfill({ path: path.join(output, "public/docs/demo/assets/dot.png") });
    const relative = decodeURIComponent(url.pathname.slice(base.length));
    if (failSearch && relative.endsWith(".json")) {
      await route.fulfill({ status: 503, body: "" });
      return;
    }
    const file = path.resolve(output, !relative || relative.endsWith("/") ? relative + "index.html" : relative);
    if (url.origin === origin && url.pathname.startsWith(base) && file.startsWith(output + path.sep)) {
      try {
        await route.fulfill({ path: file });
        return;
      } catch { /* 缺失资源也报告请求地址 */ }
    }
    errors.push(url.href);
    await route.abort();
  });
  const root = origin + base;
  await visitReading(page, root, javaScriptEnabled);
  await page.goto(root);
  await expect(page.locator("#original")).toHaveText("原有首页");
  await expect(page.locator("#content > h1")).toHaveText("开发笔记与工具");
  await expect(page.locator("#content > h2")).toHaveText(["资源库", "推荐阅读"]);
  const primary = page.locator("#primary");
  await expect(primary.locator(".sb-link")).toHaveText(["首页", "知识库", "开源收藏", "工具库", "Skills", "Agents", "工作流", "关于本站"]);
  assert.equal(await primary.locator(".sb-link svg").evaluateAll(items => new Set(items.map(el => el.getBoundingClientRect().left)).size), 1);
  const cards = await page.locator(".sb-card").evaluateAll(items => items.map(el => [el.offsetLeft, el.offsetWidth, el.offsetHeight]));
  assert.deepEqual(cards.slice(0, 3), cards.slice(3));
  if (javaScriptEnabled) await expect(page.locator(".sb-bar [data-search-open]")).toBeVisible();
  await primary.getByText("关于本站").click();
  await expect(page.locator("#content h1")).toHaveText("我的简介");
  await expect(page.locator("#directory")).toHaveCount(0);
  await expect(primary.locator("[aria-current=page]")).toHaveText("关于本站");
  await primary.getByText("知识库").click();
  await expect(page.locator("#directory")).not.toContainText(/关于|开源项目收藏|其他链接|首页/);
  await primary.getByText("开源收藏").click();
  await expect(page.locator("#directory")).not.toContainText("其他链接");
  await page.goto(root + "docs/开源项目收藏/");
  await expect(primary.locator("[aria-current=page]")).toHaveText("开源收藏");
  await expect(page.locator("#content .sb-bookmark-title").last()).toHaveText("读物");
  await expect(page.locator("#content .sb-bookmark-link").last()).toHaveAttribute("href", reading.fields.url);
  await page.goto(root);
  if (!javaScriptEnabled) await expect(page.locator("[data-search-open]:visible")).toHaveCount(0);
  if (process.env.SITE_SHOTS && javaScriptEnabled && base === "/") {
    await page.screenshot({ path: path.join(process.env.SITE_SHOTS, "home.png") });
  }
  await expect(page.locator(".sb-card b")).toHaveText(["知识库", "开源收藏", "工具库", "Skills", "Agents", "工作流"]);
  await expect(page.locator(".sb-recommend")).toHaveCount(6);
  await page.locator(".sb-recommend").first().click();
  await expect(page).toHaveURL(root + "docs/demo/release/");
  await expect(page.locator("#verify")).toHaveText("核对安装包");
  // WS-07、WEB-01 对照桌面 ui.ts 的默认两栏宽度，手工拖拽仅留本机。
  assert.deepEqual(await page.locator("#directory, #outline").evaluateAll(nodes=>nodes.map(el=>el.offsetWidth)), [260,280]);
  if (!javaScriptEnabled && base === "/") await checkExample(page, output);
  await expect(page.locator("article img")).toHaveAttribute("src", base + "public/docs/demo/assets/dot.png");
  await expect(page.locator(".sb-tree [aria-current=page]")).toHaveText(title);
  await expect(page.locator(".sb-columns > ul > li")).toHaveCount(2);
  await expect(page.locator(".hextra-code-block")).toHaveCount(2);
  await expect(page.getByRole("link", { name: "下一篇", exact: true })).toHaveAttribute("href", base + "docs/more/");
  await expect(page.locator("a[rel=next]")).toHaveAttribute("href", base + "docs/more/");
  if (process.env.SITE_SHOTS && javaScriptEnabled && base === "/") {
    await page.screenshot({ path: path.join(process.env.SITE_SHOTS, "article.png") });
  }
  if (javaScriptEnabled) {
    await page.keyboard.press("Control+k");
    await page.locator(".hextra-search-input").fill("核对安装包");
    await page.locator('dialog a[href$="#verify"]').first().click({ timeout: 5000 });
    await expect(page).toHaveURL(root + "docs/demo/release/#verify");
    for (const width of [1440, 1024, 900, 899, 390]) {
      await page.setViewportSize({ width, height: 864 });
      assert.equal(await page.locator("html").evaluate(element => element.scrollWidth), width);
      const opener = page.locator('[aria-controls="directory"]');
      if (width < 900) {
        await opener.click();
        await expect(page.locator("#directory")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(opener).toBeFocused();
        await expect(page.locator("#directory")).toBeHidden();
      } else {
        await expect(page.locator("#directory")).toBeVisible();
      }
    }
    await page.goto(root + "docs/guide/");
    await expect(page.locator(".sb-columns > ul > li")).toHaveCount(2);
    await expect(page.locator("#outline")).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto(root + "docs/fav/");
    const items = page.locator(".sb-columns > ul > li");
    await expect(items.locator("h3")).toHaveText(["图书", "工具", "其他"]);
    const widths = await items.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    assert(widths[1] / widths[0] > 1.9 && Math.abs(widths[0] - widths[2]) < 1);
    await page.goto(root + "docs/demo/release/");
    await expect(page.locator("#outline nav a")).toHaveText(["核对安装包", "深层小节", "第三级"]);
    await page.locator("#outline nav a").first().click();
    await expect(page.locator("#outline [aria-current]")).toHaveText("核对安装包");
    await page.locator("#filter").fill("进一步");
    await expect(page.locator(".sb-tree a:visible")).toHaveText(["进一步阅读"]);
    await page.locator(".sb-tree a:visible").click();
    await expect(page.locator("article h1")).toHaveCount(1);
    await expect(page.locator("#outline nav a")).toHaveText(["说明", "说明"]);
    await page.locator("#outline nav a").last().click();
    assert.equal(decodeURIComponent(new URL(page.url()).hash), "#说明-1");
    await expect(page.locator("article :target")).toHaveText("说明");
    await page.goto(root + "404.html");
    await page.getByRole("link", { name: "搜索公开资料" }).click();
    await expect(page).toHaveURL(root + "search/");
    await page.goto(root + "agents/");
    await expect(page.locator("main")).toContainText("交付");
    failSearch = true;
    await page.getByRole("button", { name: "本库检索" }).click();
    const retry = page.getByRole("button", { name: "重试" });
    await expect(retry).toBeVisible();
    failSearch = false;
    await retry.click();
    await expect(retry).toBeHidden();
    await page.locator(".hextra-search-input").fill("Electron");
    await expect(page.locator("dialog [role=option]")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog")).toBeHidden();
    await page.keyboard.press("Control+k");
    await page.locator(".hextra-search-input").fill("Electron");
    await expect(page.locator("dialog [role=option]").first()).toBeVisible();
  }
  await visitSkill(page, root, javaScriptEnabled);
  await visitResources(page, root, javaScriptEnabled);
  await page.close();
  assert.deepEqual(errors, []);
}

try {
  const version = execFileSync(hugo, ["version"], { encoding: "utf8" });
  assert.match(version, /^hugo v0\.172\.4(?:-[\da-f]+)?\+withdeploy /);
  console.log(version.trim());
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_BIN });
  try {
    let baseline;
    for (const [name, base] of [["before", "/"], ["root", "/"], ["nested", "/sub/"], ["withdrawn", "/"]]) {
      const withdraw = name === "withdrawn";
      const site = path.join(source, name);
      await mkdir(site);
      const plan = await prepare(site, withdraw, name !== "before");
      const destination = path.join(site, "public");
      execFileSync(hugo, ["--source", site, "--destination", destination, "--baseURL", origin + base,
        "--cacheDir", path.join(source, "cache"), "--noBuildLock", "--printPathWarnings", "--panicOnWarning"], {
        stdio: "inherit", env: { ...process.env, HUGO_MODULE_PROXY: "off", GOPROXY: "off" },
      });
      const result = await inspect(destination, withdraw);
      const checked = await checkOutput(destination, plan, origin + base, ["PRIVATE_MARK", "PRIVATE_BINARY"]);
      assert.deepEqual({ ...checked }, result);
      if (withdraw) {
        await writeFile(path.join(destination, "hidden.js"), "PRIVATE_MARK");
        await assert.rejects(checkOutput(destination, plan, origin + base, []), /hidden.js/);
        const file = path.join(site, "content/docs/alpha.md");
        await writeFile(file, (await readFile(file, "utf8")).replace(oss, oss + "&Signature=example"));
        assert.throws(() => execFileSync(hugo, ["--source", site, "--destination", path.join(site, "unsafe"),
          "--cacheDir", path.join(source, "cache"), "--noBuildLock"], {
          stdio: "pipe", env: { ...process.env, HUGO_MODULE_PROXY: "off", GOPROXY: "off" },
        }), e => /图片含凭据或未审核参数/.test(e.stdout + e.stderr));
      }
      if (name === "before") {
        baseline = result;
        continue;
      }
      if (name === "root") {
        assert.deepEqual(result, baseline, "桌面操作改变了公开页面、索引或路径");
        console.log("安装与运行前后逐文件比对一致", Object.keys(result).length);
      }
      if (!withdraw) for (const enabled of [true, false]) await visit(browser, destination, base, enabled);
    }
  } finally {
    await browser.close();
  }
} finally {
  await rm(source, { recursive: true, force: true });
}
