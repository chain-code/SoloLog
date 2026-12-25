import { afterEach, expect, it } from "vitest";
import { checkOutput, publicPlan } from "../../src/site/output.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);
const base = "https://example.org/sub/";
const plan = publicPlan({"_index.md":"{}","docs/_index.md":"{}","docs/文章.md":'{"aliases":["/docs/旧/"]}'},{});
const head = (route:string) => '<link rel="canonical" href="'+base+route+'">';
async function output(extra:Record<string,string> = {}, index = "[]", blocked:string[] = [],scope=plan) {
  const root = await tempDir();
  const search = "search."+sha256Hex(index)+".json";
  const html = Object.fromEntries([...plan.pages.values()].map(file=>[file,head(file.slice(0,-10))]));
  await writeFiles(root,{...html,"docs/旧/index.html":head("docs/文章/"),"404.html":"404",[search]:index,
    "index.html":head("")+'<a href="docs/文章/#标题">正文</a><div data-index="'+search+'"></div>',
    "docs/文章/index.html":head("docs/文章/")+'<h1 id="标题">首篇</h1>', ...extra});
  return checkOutput(root,scope,base,blocked);
}

it("按批准路径逐页查规范地址、标题锚点、旧别名、搜索和意外输出",async()=>{
  const record = {route:"/sub/docs/文章/",title:"首篇",section:"docs",headings:[{anchor:"标题",title:"标题"}]};
  const index = JSON.stringify([record]);
  const js = "js/reading."+sha256Hex("unexpected")+".js";
  const locked = {...plan,theme:{"themes/solobase/assets/js/reading.js":sha256Hex("audited")}};
  await expect(output({[js]:"unexpected"},index,[],locked)).rejects.toThrow("与离线主题不符 "+js);
  const safe = "js/reading."+sha256Hex("audited")+".js";
  await expect(output({[safe]:"audited"},index,[],locked)).resolves.toBeDefined();
  const other = "js/core/code-copy."+sha256Hex("code")+".js";
  const hextra = {...plan,theme:{"themes/hextra/assets/js/core/code-copy.js":sha256Hex("code")}};
  await expect(output({[other]:"code"},index,[],hextra)).resolves.toBeDefined();
  const dialog = "js/dialog."+sha256Hex("dialog")+".js";
  await expect(output({[dialog]:"dialog"},index,[],locked)).resolves.toBeDefined();
  const picture = "public/docs/img.png";
  const scope = {...plan,images:publicPlan({},{"docs/img.png":"cG5n"}).images};
  expect(scope.images.get(picture)).toBe(sha256Hex("png"));
  await expect(output({},index,[],scope)).rejects.toThrow("缺少公开产物 "+picture);
  await expect(output({[picture]:"other"},index,[],scope)).rejects.toThrow("附件摘要不符 "+picture);
  await expect(output({"hidden.js":"code"},index)).rejects.toThrow("摘要不符 hidden.js");
  await expect(output({[picture]:"png","sky.svg":"icon"},index,[],scope)).resolves.toBeDefined();
  expect(()=>publicPlan({"x.md":""},{})).toThrow();
  expect(()=>publicPlan({"x.md":'{"aliases":false}'},{})).toThrow();
  expect(await output({},index)).toHaveProperty("404.html",sha256Hex("404"));
  const bad:Record<string,string>[] = [
    {"static/old.js":"x"},{"rss.xml":"x"},{"docs/旧/index.html":head("docs/")},
    {"404.html":'<img src="/sub/private.png">'},{"404.html":'<a href="docs/文章/#错误"></a>'},
    {"404.html":'<a href="/docs/"></a>'},{"404.html":'<a href="file:///secret"></a>'},
    {"404.html":"PRIVATE_X"},{"404.html":'<script>alert(1)</script>'},
  ];
  for (const extra of bad) await expect(output(extra,index,["PRIVATE_X"])).rejects.toThrow();
  await expect(output({},JSON.stringify([{...record,route:"/sub/secret/"}]))).rejects.toThrow();
  await expect(output({},JSON.stringify([{...record,headings:[{anchor:"错"}]}]))).rejects.toThrow();
  await expect(output({}, "[]")).rejects.toThrow();
});

it("WEB-01 允许排除旧文章的搜索记录，图表只允许本页生成的图像", async()=>{
  const uri="data:image/svg+xml;base64,"+Buffer.from("<svg/>").toString("base64");
  const scope=publicPlan({"_index.md":"{}","docs/_index.md":"{}","docs/文章.md":JSON.stringify({
    aliases:["/docs/旧/"],bookSearchExclude:true,sbDiagrams:{chart:"<svg/>"},
  })},{});
  const page=(source:string)=>({"docs/文章/index.html":head("docs/文章/")+'<h1 id="标题">首篇</h1><img src="'+source+'">'});
  await expect(output(page(uri),"[]",[],scope)).resolves.toBeDefined();
  await expect(output(page(uri+"X"),"[]",[],scope)).rejects.toThrow();
  await expect(output(page(uri),JSON.stringify([{route:"/sub/docs/文章/",title:"首篇",section:"docs",headings:[]}]),[],scope)).rejects.toThrow();
});

