import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDoc } from "../../src/vault/docs.ts";
import { cleanupTempDirs, makeVault } from "../helpers.ts";

afterEach(cleanupTempDirs);

describe("读文章", () => {
  it("R-6 空路径是首页，标题是「首页」", async () => {
    const vault = await makeVault();
    const doc = await readDoc(vault, "");
    expect(doc).toMatchObject({ path: "", kind: "home", title: "首页", special: false });
    expect(doc.body.trim()).toBe("首页正文");
  });

  it("R-1 正文不含 front matter，带属性和版本号；E-7 文件里的 date、tags 不读", async () => {
    const vault = await makeVault({
      "docs/go/a.md": "---\ntitle: Go 基础\nweight: 2\ndate: 2021-04-07 16:58:12\ntags: [go]\n---\n\n# 第一章\n",
    });
    const doc = await readDoc(vault, "go/a.md");
    expect(doc).toMatchObject({
      path: "go/a.md",
      kind: "article",
      title: "Go 基础",
      body: "\n# 第一章\n",
    });
    expect(doc.props).toEqual({ title: "Go 基础", weight: 2, private: false, flat: false, collapse: false });
    expect(doc.version).toMatch(/^[0-9a-f]{16}$/);
  });

  it("R-7 特殊目录的目录页标为 special", async () => {
    const vault = await makeVault({ "docs/about/_index.md": "---\ntitle: 关于\nspecial: true\n---\n联系我\n" });
    expect(await readDoc(vault, "about/_index.md")).toMatchObject({ kind: "section", special: true, title: "关于" });
  });

  it("标题缺省时用文件名；带 BOM 的文件照常读出 front matter", async () => {
    const vault = await makeVault({
      "docs/无标题.md": "正文",
      "docs/bom.md": "﻿---\ntitle: 有 BOM\n---\n正文",
    });
    expect((await readDoc(vault, "无标题.md")).title).toBe("无标题");
    expect(await readDoc(vault, "bom.md")).toMatchObject({ title: "有 BOM", body: "正文" });
  });

  it("E-3 版本号随文件内容变化", async () => {
    const vault = await makeVault({ "docs/a.md": "一" });
    const before = (await readDoc(vault, "a.md")).version;
    await fs.writeFile(path.join(vault, "docs", "a.md"), "二");
    expect((await readDoc(vault, "a.md")).version).not.toBe(before);
  });

  it("K-4 只能打开 docs 里的 Markdown 文件", async () => {
    const vault = await makeVault({ "docs/a.png": "png" });
    await expect(readDoc(vault, "a.png")).rejects.toMatchObject({ code: "bad_request" });
    await expect(readDoc(vault, "../_index.md")).rejects.toMatchObject({ code: "bad_request" });
    await expect(readDoc(vault, "missing.md")).rejects.toMatchObject({ code: "not_found" });
  });
});
