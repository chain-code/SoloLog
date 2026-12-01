import { describe, expect, it, vi } from "vitest";
import { type LinkContext, linkLabel, linkProblem, linkTarget } from "../../src/renderer/features/reader/linkTargets.ts";

vi.mock("../../src/renderer/api/index.ts", () => ({ api: {} }));

const target = (href: string, current = "Go/a.md") => linkTarget(current, href);

describe("R-5 链接指到哪", () => {
  it("本文锚点：解码；只有 # 的无效", () => {
    expect(target("#小节")).toEqual({ kind: "heading", id: "小节" });
    expect(target("#%E5%B0%8F%E8%8A%82")).toEqual({ kind: "heading", id: "小节" });
    expect(target("#")).toEqual({ kind: "invalid" });
  });

  it("仓库里的文章：按当前文章所在的目录解析，带锚点", () => {
    expect(target("b.md")).toEqual({ kind: "doc", path: "Go/b.md", anchor: "" });
    expect(target("../Python/c.md#第%20二节")).toEqual({ kind: "doc", path: "Python/c.md", anchor: "第 二节" });
    expect(target("about/_index.md", "")).toEqual({ kind: "doc", path: "about/_index.md", anchor: "" });
  });

  it("网址（// 开头的按 https）、邮箱；大小写不分，前后的空白不算", () => {
    expect(target("https://example.com/a#b")).toEqual({ kind: "web", url: "https://example.com/a#b" });
    expect(target(" HTTP://example.com ")).toEqual({ kind: "web", url: "HTTP://example.com" });
    expect(target("//example.com/x")).toEqual({ kind: "web", url: "https://example.com/x" });
    expect(target("mailto:a@example.com")).toEqual({ kind: "mail", url: "mailto:a@example.com" });
  });

  it("别的都无效：站内地址、别的协议、不是文章的文件、跑出 docs 的、空的", () => {
    for (const href of ["/docs/x/", "javascript:alert(1)", "file:///C:/Windows/system32/calc.exe", "data:text/html,x", "a.pdf", "../../README.md", ""]) {
      expect(target(href), href).toEqual({ kind: "invalid" });
    }
  });
});

describe("R-5 打不开的原因、小窗里写的", () => {
  const context: LinkContext = {
    hasHeading: (id) => id === "第二节",
    hasDoc: (path) => path === "Go/b.md",
    headingTitle: (id) => (id === "第二节" ? "第二节（修订）" : undefined),
    docTitle: (path) => (path === "Go/b.md" ? "另一篇" : undefined),
  };
  const problem = (href: string) => linkProblem(target(href), context);
  const label = (href: string) => linkLabel(target(href), context);

  it("文中没有的标题、找不到的文章、无效的地址；网址、邮箱不检查", () => {
    expect(problem("#第二节")).toBeNull();
    expect(problem("#第三节")).toBe("文中没有这个标题");
    expect(problem("b.md#随便")).toBeNull();
    expect(problem("c.md")).toBe("找不到这篇文章：Go/c.md");
    expect(problem("/docs/x/")).toBe("链接地址无效，无法打开");
    expect(problem("https://不存在.example")).toBeNull();
    expect(problem("mailto:nobody@example.com")).toBeNull();
  });

  it("本文写标题，文章写标题和锚点，网址不写协议和末尾的斜杠、解码成能读的", () => {
    expect(label("#第二节")).toBe("本文：第二节（修订）");
    expect(label("b.md")).toBe("另一篇");
    expect(label("b.md#小节")).toBe("另一篇 › 小节");
    expect(label("c.md")).toBe("Go/c.md");
    expect(label("https://zh.wikipedia.org/wiki/%E9%93%BE%E6%8E%A5/")).toBe("zh.wikipedia.org/wiki/链接");
    expect(label("mailto:a@example.com")).toBe("a@example.com");
  });
});
