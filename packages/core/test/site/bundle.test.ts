import path from "node:path";
import { writeFile, rm, mkdir, symlink } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { writeFiles, tempDir, cleanupTempDirs } from "../helpers.ts";
import { makeManifest, verifyTheme } from "../../src/site/bundle.ts";

afterEach(cleanupTempDirs);

async function fixture() {
  const root = await tempDir("theme");
  await writeFiles(root, {
    "themes/hextra/LICENSE": "fixture",
    "themes/hextra/layouts/baseof.html": "base",
    "themes/solobase/layouts/home.html": "home",
    "themes/solobase/layouts/docs/single.html": "article",
    "themes/solobase/assets/css/reading.css": "shared",
    "hugo.toml": "title='测试'",
  });
  const data = await makeManifest(root, "1.1.0");
  const file = path.join(root, "manifest.json");
  await writeFile(file, JSON.stringify(data));
  return { root, file, data };
}

it("WEB-01 主题包能离线核对，少文件、换内容或多出未审核模板均拒绝", async () => {
  const { root } = await fixture();
  expect(await verifyTheme(root)).toEqual({ version: "1.1.0", hextra: "v0.13.0", hugo: "v0.172.4+withdeploy" });
  const extra = path.join(root, "draft.txt");
  await writeFile(extra, "不可发布");
  await expect(verifyTheme(root)).rejects.toThrow(/draft.txt/);
  await rm(extra);
  const article = path.join(root, "themes/solobase/layouts/docs/single.html");
  await writeFile(article, "changed");
  await expect(verifyTheme(root)).rejects.toThrow(/single.html/);
  await rm(article);
  await expect(verifyTheme(root)).rejects.toThrow(/single.html/);
});
it("WEB-01 不能把替代版本、旧格式、空包和链接目录当作完整主题", async () => {
  const { root, file, data } = await fixture();
  for (const change of [{ hextra: "main" }, { format: 0 }, { files: {} }, { hugo: "v0.171.0" }]) {
    await writeFile(file, JSON.stringify({ ...data, ...change }));
    await expect(verifyTheme(root)).rejects.toThrow();
  }
  const empty = await tempDir("blank");
  await expect(makeManifest(empty, "1.1.0")).rejects.toThrow();
  await mkdir(path.join(empty, "themes"));
  await expect(verifyTheme(empty)).rejects.toThrow();
  await symlink(empty, path.join(root, "outside"), "junction");
  await expect(makeManifest(root, "1.1.0")).rejects.toThrow(/链接/);
  await expect(verifyTheme(path.join(root, "outside"))).rejects.toThrow(/链接/);
});

it("WEB-01 设置中的站点示例只能来自校验通过的主题包",async()=>{
  const {example}=await import("../../src/site/example.ts");
  const {root,file}=await fixture();
  const page=path.join(root,"example.html");
  await expect(example()).rejects.toThrow(/示例/);
  const text="<article>示例正文</article>";
  await writeFile(page,text);
  await expect(example(root)).rejects.toThrow(/example.html/);
  await writeFile(file,JSON.stringify(await makeManifest(root,"1.1.0")));
  expect(await example(root)).toBe(text);
  await writeFile(page,"错误");
  await expect(example(root)).rejects.toThrow(/example.html/);
});
