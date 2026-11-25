import { describe, expect, it } from "vitest";
import { resolveDocHref, resolveResourceUrl, vaultFilePath } from "../../src/renderer/features/reader/vaultPaths.ts";

describe("R-2、R-5 文章路径和资源地址", () => {
  it("R-2 文章在站内的路径是 /vault/docs/<路径>（每段编码），首页是 /vault/_index.md", () => {
    expect(vaultFilePath("Go/a.md")).toBe("/vault/docs/Go/a.md");
    expect(vaultFilePath("编程语言/a b.md")).toBe("/vault/docs/%E7%BC%96%E7%A8%8B%E8%AF%AD%E8%A8%80/a%20b.md");
    expect(vaultFilePath("")).toBe("/vault/_index.md");
  });

  it("R-2 路径里的 % # ? 也编码，免得打乱地址", () => {
    expect(vaultFilePath("C#/100%/what?.md")).toBe("/vault/docs/C%23/100%25/what%3F.md");
  });

  it("R-2 正文里的相对资源地址按文章所在的目录解析成站内路径，带上查询串和锚点", () => {
    expect(resolveResourceUrl("编程语言/Go/a.md", "assets/x.png")).toBe(
      "/vault/docs/%E7%BC%96%E7%A8%8B%E8%AF%AD%E8%A8%80/Go/assets/x.png",
    );
    expect(resolveResourceUrl("a/b.md", "../img/%E5%9B%BE.png?v=2#x")).toBe("/vault/docs/img/%E5%9B%BE.png?v=2#x");
    expect(resolveResourceUrl("a/b.md", "./中文 图.png")).toBe("/vault/docs/a/%E4%B8%AD%E6%96%87%20%E5%9B%BE.png");
    expect(resolveResourceUrl("a/b.md", "assets\\x.png")).toBe("/vault/docs/a/assets/x.png");
    // 首页按仓库根目录解析
    expect(resolveResourceUrl("", "static/logo.png")).toBe("/vault/static/logo.png");
  });

  it("R-2 文件名里不是转义的 % 写成 %25（协议解码时不出错），已经转义的不动", () => {
    expect(resolveResourceUrl("a/b.md", "100%.png")).toBe("/vault/docs/a/100%25.png");
    expect(resolveResourceUrl("a/b.md", "50%off%20x.png")).toBe("/vault/docs/a/50%25off%20x.png");
    expect(decodeURIComponent(resolveResourceUrl("a/b.md", "100%.png"))).toBe("/vault/docs/a/100%.png");
  });

  it("R-2 带协议的、站内绝对路径、本文锚点、空地址原样", () => {
    for (const url of ["https://example.com/a.png", "data:image/png;base64,AA==", "blob:app://sololog/1", "/images/a.png", "#x", ""]) {
      expect(resolveResourceUrl("a/b.md", url)).toBe(url);
    }
  });

  it("R-5 正文里的相对链接按当前文章的目录解析，带上锚点", () => {
    expect(resolveDocHref("编程语言/Go/a.md", "b.md")).toEqual({ path: "编程语言/Go/b.md", anchor: "" });
    expect(resolveDocHref("编程语言/Go/a.md", "../Python/c.md#%E5%B0%8F%E8%8A%82")).toEqual({
      path: "编程语言/Python/c.md",
      anchor: "小节",
    });
    expect(resolveDocHref("", "about/_index.md")).toEqual({ path: "about/_index.md", anchor: "" });
    expect(resolveDocHref("a/b.md", "./%E4%B8%AD%E6%96%87.md")).toEqual({ path: "a/中文.md", anchor: "" });
    expect(resolveDocHref("a/b.md", "其他 文章.md?x=1#第二节")).toEqual({ path: "a/其他 文章.md", anchor: "第二节" });
  });

  it("R-5 不是 .md、跑出 docs、绝对地址的不当作文章", () => {
    expect(resolveDocHref("a/b.md", "../../x.md")).toBeNull();
    expect(resolveDocHref("a/b.md", "file.pdf")).toBeNull();
    expect(resolveDocHref("a/b.md", "/docs/a/b/")).toBeNull();
    expect(resolveDocHref("a/b.md", "C:/Users/me/x.md")).toBeNull();
  });
});
