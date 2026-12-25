// WEB-01 只组装已锁定的离线材料。开发、检查和安装包走同一入口。
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import * as icons from "lucide-vue-next";
import { h } from "vue";
import { renderToString } from "vue/server-renderer";
import { LIBRARIES } from "../packages/core/src/contract/libraries.ts";
import { BOOKMARK_SORT, TOOL_SORT, CARD_ICONS, RESOURCE_READING_FIELDS, RESOURCE_TABS } from "../packages/core/src/contract/resourceFields.ts";
import { PUBLIC_FIELDS } from "../packages/core/src/site/resources.ts";
import { HEXTRA_COMMIT, makeManifest, verifyTheme } from "../packages/core/src/site/bundle.ts";

const root = path.resolve(import.meta.dirname, "..");
const app = path.join(root, "packages/app");
const source = path.join(root, "themes/solobase");
const archive = path.join(root, "vendor/hextra-0.13.0.tar.gz");
const sha = "f60fc17457a34b522c0d91a56d9bcbb6827a2da8dfb1dd88bf777320a9d9ec14";
const upstream = [
  "LICENSE", "hugo.toml", "i18n/en.yaml", "i18n/zh-cn.yaml", "data/icons.yaml",
  "assets/css/compiled/main.css", "assets/js/core/code-copy.js", "assets/js/search-dialog.js",
  "layouts/baseof.html", "layouts/_partials/utils/icon.html",
  ...["language-direction", "site-data"].map(name => `layouts/_partials/utils/hugo-compat/${name}.html`),
  ...["codeblock", "codeblock-copy-button", "search-dialog", "search-trigger"]
    .map(name => `layouts/_partials/components/${name}.html`),
];

async function extract(target) {
  if (createHash("sha256").update(await readFile(archive)).digest("hex") !== sha) {
    throw new Error("Hextra 固定归档校验失败");
  }
  await mkdir(target, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", target,
    ...upstream.map(name => `hextra-${HEXTRA_COMMIT}/${name}`)]);
}

async function browserScript(target) {
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ["themes/solobase/site.js"],
    outfile: path.join(target, "assets/js/reading.js"),
    bundle: true, platform: "browser", minify: true, metafile: true,
  });
  for (const name of Object.keys(metafile.inputs)) {
    if (!["themes/solobase/site.js", "packages/core/src/index/tokenize.ts",
      "packages/core/src/contract/resourceFields.ts", "packages/core/src/contract/skillFields.ts"].includes(name)
      && !name.startsWith("node_modules/minisearch/")) {
      throw new Error(`站点脚本依赖未经审核：${name}`);
    }
  }
}

async function sharedFiles(target) {
  const renderer = path.join(app, "src/renderer");
  for (const name of ["reading-tokens.css", "reading.css"]) {
    await copyFile(path.join(renderer, "styles", name), path.join(target, "assets/css", name));
  }
  for (const name of ["sky.svg", "logo.png"]) {
    await copyFile(path.join(renderer, "public", name), path.join(target, "assets", name));
  }
  const symbols = {};
  for (const name of [...LIBRARIES.map(item => item.icon), ...CARD_ICONS, "Star", "ArrowLeft", "ArrowUpRight", "House", "Search", "ChevronRight",
    "ChevronLeft", "FileText", "Folder", "PanelLeft", "ListTree", "List", "Info", "Link"]) {
    symbols[name] = await renderToString(h(icons[name], { size: 18, "aria-hidden": true }));
  }
  await mkdir(path.join(target, "data"));
  await writeFile(path.join(target, "data/sbicons.json"), JSON.stringify(symbols));
  await writeFile(path.join(target, "data/libraries.json"), JSON.stringify(LIBRARIES));
  const fields = { skills: RESOURCE_READING_FIELDS.skills };
  for (const [type, allowed] of Object.entries(PUBLIC_FIELDS)) {
    fields[type] = RESOURCE_READING_FIELDS[type].filter(field => allowed.includes(field.key));
  }
  const reading = { fields, tabs: RESOURCE_TABS, sort: {bookmarks:BOOKMARK_SORT,tools:TOOL_SORT} };
  await writeFile(path.join(target, "data/reading.json"), JSON.stringify(reading));
}

// 仅建立空栏目，六库页面由 core/site 对获准输入单独生成。
async function entrances(directory) {
  for (const { key, title } of [...LIBRARIES.slice(1), { key: "search", title: "搜索" }]) {
    const folder = path.join(directory, "content", key);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "_index.md"), JSON.stringify({ title }) + "\n");
  }
}

// PUB-02 组装时不依赖用户安装的 Hugo。版式片段由 test:site 在真实合成站点生成并逐次核对。
async function example(directory, target) {
  const body = await readFile(path.join(source, "example.html"), "utf8");
  const css = await Promise.all([
    path.join(directory, "themes/hextra/assets/css/compiled/main.css"),
    ...["reading-tokens", "reading", "site"].map(name => path.join(target, "assets/css", name + ".css")),
  ].map(name => readFile(name, "utf8")));
  const csp = "default-src 'none';style-src 'unsafe-inline'";
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>${css.join("\n")}</style></head><body>${body}</body></html>`;
  await writeFile(path.join(directory, "example.html"), html);
}

export async function buildSite(directory) {
  if ((await readdir(directory)).length) throw new Error("组装主题需要空目录");
  const target = path.join(directory, "themes/solobase");
  await extract(path.join(directory, "themes/hextra"));
  await copyFile(path.join(source, "hugo.toml"), path.join(directory, "hugo.toml"));
  for (const name of ["layouts", "assets"]) {
    await cp(path.join(source, name), path.join(target, name), { recursive: true });
  }
  await sharedFiles(target);
  await example(directory, target);
  await browserScript(target);
  await entrances(directory);
  const { version } = JSON.parse(await readFile(path.join(app, "package.json"), "utf8"));
  const manifest = await makeManifest(directory, version);
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2));
  return verifyTheme(directory);
}

if (import.meta.main) {
  const destination = path.join(app, "dist/site");
  await rm(destination, { recursive: true, force: true });
  await mkdir(destination, { recursive: true });
  console.log("离线主题", await buildSite(destination));
}
