import { expect, it } from "vitest";
import { parse } from "yaml";
import { hugoArticle } from "../../src/vault/hugoArticle.ts";
import { splitFile } from "../../src/vault/frontMatterEdit.ts";

it("RES-06 旧头合并保留正文、注释、私有与已有字段，大小写不重复，二次运行无更改",()=>{
  const input="\uFEFF---\r\nTitle: 示例\r\nwight: 4\r\nDraft: 'true'\r\ndate: 2024-04-01 09:00:00\r\n# 留言\r\nextra: [a, b]\r\n---\r\n\r\n## 示例\r\n";
  const normalized=hugoArticle("docs/demo.md",input);
  const result=splitFile(normalized);
  expect(result.body).toBe(splitFile(input).body);
  expect(parse(result.inner!)).toMatchObject({title:"示例",weight:4,draft:true,date:"2024-04-01T09:00:00",extra:["a","b"]});
  expect(result.inner).toContain("# 留言");
  expect(normalized).not.toContain("wight:");
  expect(hugoArticle("docs/demo.md",normalized)).toBe(normalized);
});

it("RES-06 缺头补固定模板，不将正文横线或无效头误作为公开文章",()=>{
  const text="## 说明\n\n保留空白  \n";
  for (const [key,title] of [["docs/问答.md","问答"],["docs/教程/_index.md","教程"],["_index.md","首页"]]) {
    const result=hugoArticle(key,text);
    expect(parse(splitFile(result).inner!)).toMatchObject({title,weight:1});
    expect(splitFile(result).body).toBe(text);
    expect(result).toContain("# bookHidden: false");
    expect(hugoArticle(key,result)).toBe(result);
  }
  for(const raw of ["---\ndraft: true\n","---\ndraft: true\nDraft: false\n---","---\ndraft: maybe\n---","+++\ndraft = true\n+++"]) {
    expect(()=>hugoArticle("docs/a.md",raw)).toThrow("docs/a.md");
  }
});

it("RES-06 输出到全新目录，不覆盖原库，不复制管理约定和私有外部配置",async()=>{
  const {copyArticles} = await import("../../src/vault/hugoArticle.ts");
  const {makeVault,tempDir,cleanupTempDirs}=await import("../helpers.ts");
  const {readFile,readdir,unlink}=await import("node:fs/promises");
  const path=await import("node:path");
  try {
    const root=await makeVault({"docs/a.md":"介绍","docs/AGENTS.md":"约定","docs/claude.md":"约定","docs/文章/claude.md":"---\ntitle: 工具介绍\n---\n文章","docs/图.png":"图片","secret":"忽略"});
    const output=path.join(await tempDir(),"output");
    expect(await copyArticles(root,output)).toMatchObject({articles:3,assets:1});
    expect((await readdir(path.join(output,"docs"))).sort()).toEqual(["a.md","图.png","文章"]);
    expect(await readFile(path.join(root,"docs/a.md"),"utf8")).toBe("介绍");
    await expect(copyArticles(root,output)).rejects.toThrow();
    await expect(copyArticles(root,path.join(root,"docs/new"))).rejects.toThrow();
    await unlink(path.join(output,"_index.md"));
    const next=path.join(await tempDir(),"next");
    expect(await copyArticles(output,next)).toEqual({articles:2,assets:1,changed:0});
  } finally {await cleanupTempDirs();}
});

it("RES-06 数字标题、推荐与 Book 布尔、异常权重按文章解释",()=>{
  const raw="---\ntitle: 0\nspecial: 'true'\nbookHidden: 'false'\n---\n";
  expect(parse(splitFile(hugoArticle("docs/a.md",raw)).inner!)).toMatchObject({title:"0",special:true,bookHidden:false});
  for(const weight of ["5.0x","9007199254740992","'1.0'"]) {
    expect(()=>hugoArticle("docs/a.md","---\nweight: "+weight+"\n---\n")).toThrow("docs/a.md 的权重格式异常");
  }
});

it("RES-06 批量补权重不改变原同级顺序，分组目录和子页各自计算",async()=>{
  const {copyArticles}=await import("../../src/vault/hugoArticle.ts");
  const {makeVault,tempDir,cleanupTempDirs}=await import("../helpers.ts");
  const {buildTree}=await import("../../src/vault/tree.ts");
  try {
    const root=await makeVault({"docs/甲.md":"正文","docs/乙.md":"---\nweight: 9\n---\n","docs/子目录/_index.md":"---\nweight: 30\n---\n","docs/子目录/丙.md":"正文"});
    const dest=(await tempDir())+"/copy";
    await copyArticles(root,dest);
    const tree=await buildTree(dest+"/docs");
    expect(tree.map(item=>item.weight)).toEqual([30,9,10]);
    expect(tree[0].children?.[0].weight).toBe(1);
  } finally {await cleanupTempDirs();}
});
