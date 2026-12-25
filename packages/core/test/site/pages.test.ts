import { expect, it } from "vitest";
import { checkPages, checkSearch, readPage } from "../../src/site/pages.ts";

const base = new URL("https://example.org/sub/");
const current = "docs/文/index.html";
const route = "/sub/docs/%E6%96%87/";
const head = `<link rel="canonical" href="https://example.org${route}">`;
const old = "old/index.html";
const redirect = `location.replace(document.querySelector('link[rel="canonical"]').href + location.hash)`;
const hash = "a".repeat(64);
const script = `/sub/js/reading.${hash}.js`;
const index = `/sub/search.${hash}.json`;
const body = '<h1 id="标题">正文</h1>';
const page = readPage(current, head + body, false, []);
const pages = new Map([[current, page]]);
const aliases = new Map([[old, current]]);
const expected = new Map([["content/docs/文.md", current], ["content/tools/_index.md", "tools/index.html"]]);

it("PUB-02 WEB-01 仅允许离线主题脚本和原版或压缩版的别名跳转", () => {
  for (const code of [redirect, redirect.replace(" + ", "+")]) {
    const alias = readPage(old, head + `<script>${code}</script>` + body, true, []);
    const all = new Map(pages).set(old, alias);
    checkPages(all, aliases, base, new Set(all.keys()));
  }
  const html = head + `<script defer src=${script} data-index=${index}></script>`;
  const output = readPage(current, html, false, []);
  expect(output.links).toEqual([base.origin + route, script, index]);
  const files = new Set([current, script.slice(5), index.slice(5)]);
  checkPages(new Map([[current, output]]), aliases, base, files);
  files.delete(index.slice(5));
  expect(() => checkPages(new Map([[current, output]]), aliases, base, files))
    .toThrow(`${current} Error: 未公开的链接 ${index.slice(5)}`);
});

it("PUB-02 WEB-01 不能从外部或伪装的本地资源执行代码，别名不能拼接其他脚本", () => {
  const bad = [
    '<script src="https://cdn.invalid/app.js"></script>',
    `<script src="//cdn.invalid${script}"></script>`,
    `<script src="/\\cdn.invalid${script}"></script>`,
    '<script src="/sub/logo.png"></script>',
    '<script src="/sub/js/reading.x.js"></script>',
    `<script src="${script}">other()</script>`,
    `<script type="module" src="${script}"></script>`,
    `<script src="${script}" data-index="//cdn.invalid/i.json"></script>`,
    `<script>${redirect}</script>`,
    "<script></script>",
  ];
  for (const html of bad) {
    expect(() => readPage(current, html, false, [])).toThrow(current + " 含未审核的脚本");
  }
  for (const html of [
    "<script></script>", `<script src="${script}"></script>`,
    `<script src="">${redirect}</script>`, `<script>${redirect};other()</script>`,
  ]) {
    expect(() => readPage(old, html, true, [])).toThrow(old + " 含未审核的脚本");
  }
});

it("PUB-02 页面拒绝事件属性、主动嵌入和更改链接解析基准", () => {
  for (const html of [
    '<img src="/sub/logo.png" onerror="other()">',
    '<iframe srcdoc="x"></iframe>', '<object data="/sub/docs/"></object>',
    '<base href="https://cdn.invalid/">', '<meta http-equiv="refresh" content="0">',
  ]) {
    expect(() => readPage(current, html, false, [])).toThrow(current + " 含未审核的活动内容");
  }
  expect(() => readPage(current, "私有材料", false, ["私有材料"])).toThrow("私有材料");
});

function links(html: string, files: string[] = []) {
  const home = readPage("404.html", html, false, []);
  checkPages(new Map(pages).set("404.html", home), aliases, base, new Set([current, ...files]));
}

it("PUB-02 WEB-01 解析子路径和中文锚点，非页面附件不能带伪锚点", () => {
  links(`<a href="${route}#%E6%A0%87%E9%A2%98">章节</a><a href="https://else.invalid/">公开外链</a>`);
  links('<a href="mailto:hello@example.org">联系</a><a href="tel:123">电话</a>');
  expect(() => links(`<a href="${route}#不存在">章节</a>`)).toThrow(`404.html Error: 缺少目标锚点 ${current}#%E4%B8%8D%E5%AD%98%E5%9C%A8`);
  expect(() => links('<a href="/sub/logo.png#wrong">图</a>', ["logo.png"])).toThrow("缺少目标锚点 logo.png#wrong");
  expect(() => links('<img src="../outside.png">')).toThrow("站内地址越界 /outside.png");
  for (const href of ["javascript:void(0)", "https://someone&#64;example.org/", "https://:secret&#64;example.org/"]) {
    expect(() => links(`<a href="${href}">不可访问</a>`)).toThrow("404.html Error: 链接含凭据或未知协议");
  }
});

it("WEB-01 规范地址唯一且不越过本站，别名跳转须指向批准地址", () => {
  for (const html of ["", head + head, '<link rel="canonical" href="https://example.org/sub/">',
    head.replace('/">', '/#section">'), head.replace('/">', '/?q=1">'), head.replace("link", "a")]) {
    const candidate = readPage(current, html, false, []);
    expect(() => checkPages(new Map([[current, candidate]]), aliases, base, new Set([current])))
      .toThrow(current + " 规范地址不符");
  }
  const invalid = new Map([[current, ""]]);
  expect(() => checkPages(pages, invalid, base, new Set([current]))).toThrow(current + " 规范地址不符");
  const external = readPage(current, head.replace("example.org", "other.org"), false, []);
  expect(() => checkPages(new Map([[current, external]]), aliases, base, new Set([current]))).toThrow("站内地址越界 " + route);
});

const record = { route, section: "docs", title: "文章", headings: [{ anchor: "标题", title: "标题" }] };

it("WEB-01 只有两个独立页沿用知识库旧地址并在各自栏目检索", () => {
  for (const [folder, section] of [["about", "about"], ["开源项目收藏", "bookmarks"]]) {
    const file = "docs/" + folder + "/index.html";
    const entries = new Map([["content/docs/" + folder + "/_index.md", file]]);
    const check = (scope: string) => checkSearch(JSON.stringify([{
      ...record, route: "/sub/docs/" + folder + "/", section: scope, headings: [],
    }]), new Map(), entries, base, []);
    check(section);
    expect(() => check("docs")).toThrow("搜索地址越界或重复");
    expect(() => check("tools")).toThrow("搜索地址越界或重复");
  }
});

it("PUB-02 WEB-01 搜索索引只收录一次对应栏目，允许省略目录，禁止遗漏正文或携带私有字段", () => {
  const run = (items: unknown[]) => checkSearch(JSON.stringify(items), pages, expected, base, ["私有材料"]);
  run([record]);
  expect(() => run([])).toThrow("缺少搜索记录 " + current);
  expect(() => run([record, record])).toThrow("搜索地址越界或重复 " + current);
  expect(() => run([{ ...record, section: "tools" }])).toThrow("搜索地址越界或重复 " + current);
  expect(() => run([{ ...record, route: "/sub/docs/not-listed/" }])).toThrow("搜索地址越界或重复 docs/not-listed/index.html");
  expect(() => run([{ ...record, content: "私有材料" }])).toThrow("私有材料");
  expect(() => run([{ ...record, secret: "x" }])).toThrow("secret");
  expect(() => run([{ ...record, headings: [{ anchor: "空", title: "缺失" }] }])).toThrow("搜索结果缺少锚点 " + current + "#空");
  expect(() => checkSearch(JSON.stringify([record]), new Map(), expected, base, []))
    .toThrow("搜索结果缺少锚点 " + current + "#标题");
});

it("PUB-02 固定模板文案不造成撤回阻断，仍核对用户正文、解析实体与链接",()=>{
  expect(()=>readPage("search/index.html","<title>搜索 · SoloBase</title>",false,["搜索"])).not.toThrow();
  expect(()=>readPage("404.html","<button>搜索公开资料</button>",false,["搜索"])).not.toThrow();
  expect(()=>readPage(current,"<article>请看私&#x6709;材料</article>",false,["私有材料"])).toThrow("私有材料");
  expect(()=>readPage(current,'<a href="/docs/secret/">链接</a>',false,["docs/secret"])).toThrow();
});


it("WEB-01 页面标题、非固定块与图片替代文本不能包含撤下资料",()=>{
  for(const html of ["<title>已撤资料</title>","<div>已撤资料</div>",'<img alt="已撤资料">']) {
    expect(()=>readPage(current,html,false,["已撤资料"])).toThrow("已撤资料");
  }
});
