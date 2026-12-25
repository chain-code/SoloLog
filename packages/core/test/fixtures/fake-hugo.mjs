// 测试用的假 hugo（P-4、P-5），行为照着真的 Hugo：
// - `list all`：输出全部页面的 CSV（path,slug,title,date,expiryDate,publishDate,draft,permalink,kind,section），含首页；
//   页面来自 FAKE_HUGO_PAGES（公开的）和 FAKE_HUGO_DRAFTS（草稿），都是 JSON 数组 [{ path, title, permalink }]；
// - `config --format json`：输出 { "baseurl": FAKE_HUGO_BASEURL }（默认 https://example.com/）；
// - 其余当作构建：往 FAKE_HUGO_DEST 写首页、每个不是草稿的页面（私有目录里没写 draft 的也写，Hugo 就是这样），和这次的搜索数据；
//   页面文件的位置不带站点地址的路径部分。FAKE_HUGO_BUILD_DRAFTS=1 时草稿也构建（模拟 Hugo 配置里开了 buildDrafts）；
//   参数里有 --fail 时构建失败；FAKE_HUGO_SLEEP 让构建先等一会儿。
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
if (args[0] === "version") {
  console.log(process.env.FAKE_HUGO_VERSION ?? "hugo v0.172.4+withdeploy windows/amd64");
  process.exit(0);
}
if (existsSync("manifest.json") && existsSync("themes/solobase")) {
  await import("./fake-site.mjs");
  process.exit(0);
}
const baseUrl = process.env.FAKE_HUGO_BASEURL ?? "https://example.com/";
const basePath = new URL(baseUrl).pathname;
const drafts = JSON.parse(process.env.FAKE_HUGO_DRAFTS ?? "[]").map((page) => ({ ...page, draft: true }));
const publicPages = JSON.parse(
  process.env.FAKE_HUGO_PAGES ?? JSON.stringify([{ path: "content/docs/public.md", title: "公开文章", permalink: `${baseUrl}docs/public/` }]),
).map((page) => ({ ...page, draft: false }));
const kindOf = (page) => (page.path.endsWith("_index.md") ? "section" : "page");
const csv = (value) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

if (args[0] === "list" && args[1] === "all") {
  console.log("path,slug,title,date,expiryDate,publishDate,draft,permalink,kind,section");
  const home = { path: "content/_index.md", title: "首页", permalink: baseUrl, draft: false, kind: "home" };
  for (const page of [home, ...publicPages, ...drafts]) {
    console.log(
      [page.path, "", page.title, "2026-01-01T00:00:00+08:00", "", "", String(page.draft), page.permalink, page.kind ?? kindOf(page), "docs"]
        .map(csv)
        .join(","),
    );
  }
  process.exit(0);
}

if (args[0] === "config") {
  console.log(JSON.stringify({ baseurl: baseUrl, title: "测试站点" }));
  process.exit(0);
}

if (args.includes("--fail")) {
  console.error("Error: 构建失败了");
  process.exit(1);
}

console.log("Start building sites …");
// FAKE_HUGO_SLEEP：构建时先等这么多毫秒（测取消）
if (process.env.FAKE_HUGO_SLEEP) {
  await new Promise((resolve) => setTimeout(resolve, Number(process.env.FAKE_HUGO_SLEEP)));
}

const dest = process.env.FAKE_HUGO_DEST;
const write = (relative, content) => {
  const file = path.join(dest, ...relative.split("/"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
};
const built = [...publicPages, ...(process.env.FAKE_HUGO_BUILD_DRAFTS === "1" ? drafts : [])];
write("index.html", "<html><title>首页</title></html>");
for (const page of built) {
  const local = decodeURIComponent(new URL(page.permalink).pathname).slice(basePath.length);
  write(`${local}index.html`, `<html><head><title>${page.title} | 测试站点</title></head><body><h1>${page.title}</h1></body></html>`);
}
write(
  `en.search-data.min.${process.env.FAKE_HUGO_HASH ?? "new"}.json`,
  JSON.stringify(built.map((page, id) => ({ id, href: new URL(page.permalink).pathname, title: page.title, content: "" }))),
);
console.log(`Total in 12 ms (${args.join(" ")})`);
