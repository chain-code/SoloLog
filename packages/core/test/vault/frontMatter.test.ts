import { describe, expect, it } from "vitest";
import { parseFrontMatterInner, readDocProps } from "../../src/vault/frontMatter.ts";
import { splitFile } from "../../src/vault/frontMatterEdit.ts";

/** 整个文件 → 字段（测试里方便写） */
function parseFrontMatter(content: string) {
  return parseFrontMatterInner(splitFile(content).inner ?? "");
}

describe("front matter 拆分", () => {
  it("拆出 front matter 和正文（\n 和 \r\n）", () => {
    expect(splitFile("---\ntitle: a\n---\n正文\n")).toMatchObject({ inner: "title: a", body: "正文\n" });
    expect(splitFile("---\r\ntitle: a\r\n---\r\n正文")).toMatchObject({ inner: "title: a", body: "正文", eol: "\r\n" });
  });

  it("文件末尾就是 front matter 的结束行；空的 front matter 也算", () => {
    expect(splitFile("---\ntitle: a\n---")).toMatchObject({ inner: "title: a", body: "" });
    expect(splitFile("---\n---\n正文")).toMatchObject({ inner: "", body: "正文" });
  });

  it("没有 front matter 时整个是正文", () => {
    expect(splitFile("# 标题\n---\n")).toMatchObject({ inner: null, body: "# 标题\n---\n" });
    expect(splitFile("---\ntitle: a\n没有结束行")).toMatchObject({ inner: null, body: "---\ntitle: a\n没有结束行" });
  });
});

describe("front matter 字段", () => {
  it("L-1 读出 Hugo Book 用到的字段，注释不算字段", () => {
    const { fields, error } = parseFrontMatter(
      [
        "---",
        'title: "关于"',
        "weight: 15",
        "date: 2021-04-07 16:58:12",
        "#bookFlatSection: true",
        "bookFlatSection: true",
        "tags: [go, 基础]",
        "---",
        "",
      ].join("\n"),
    );
    expect(error).toBeUndefined();
    expect(fields).toEqual({
      title: "关于",
      weight: 15,
      date: "2021-04-07 16:58:12",
      bookflatsection: true,
      tags: ["go", "基础"],
    });
  });

  it("X-2 字段名不分大小写，和 Hugo 一样（Draft 就是 draft）", () => {
    const { fields } = parseFrontMatter(["---", "Title: 大写的", "Draft: true", "BookFlatSection: true", "---", ""].join("\n"));
    expect(fields).toEqual({ title: "大写的", draft: true, bookflatsection: true });
  });

  it("YAML 解析失败时按旧版的按行读法取字段，并给出原因", () => {
    const { fields, error } = parseFrontMatter("---\ntitle: a: b\nweight: 3\n---\n");
    expect(error).toBeTruthy();
    expect(fields).toEqual({ title: "a: b", weight: 3 });
  });

  it("空的 front matter 没有字段", () => {
    expect(parseFrontMatter("")).toEqual({ fields: {} });
    expect(parseFrontMatter("---\n\n---\n")).toEqual({ fields: {} });
  });

  it("E-8 draft 为 true（布尔或字符串）是私有", () => {
    expect(readDocProps({ draft: true }).private).toBe(true);
    expect(readDocProps({ draft: "true" }).private).toBe(true);
    expect(readDocProps({ draft: false }).private).toBe(false);
    expect(readDocProps({}).private).toBe(false);
  });

  it("E-7 属性只有标题、排序、私有（目录页另有默认展开、折叠）；排序只认整数；date、description、tags 不读", () => {
    expect(readDocProps({ title: "甲", weight: 2, tags: ["go"], date: "2026-01-01", description: "摘要" })).toEqual({
      title: "甲",
      weight: 2,
      private: false,
      flat: false,
      collapse: false,
    });
    expect(readDocProps({ weight: 1.5 }).weight).toBeUndefined();
    expect(readDocProps({ title: "  " }).title).toBeUndefined();
  });
});
