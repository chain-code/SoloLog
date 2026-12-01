import { describe, expect, it } from "vitest";
import { inlineLinkAt, withLink } from "../../src/renderer/features/reader/markdownLinks.ts";

/** 原文里写着 mark 的地方（去掉 mark）是鼠标所在的位置 */
function at(marked: string, mark = "|") {
  const offset = marked.indexOf(mark);
  return inlineLinkAt(marked.slice(0, offset) + marked.slice(offset + mark.length), offset);
}

/** 小窗里改成这样以后的原文 */
function edited(marked: string, change: { text?: string; url?: string }, inCell = false): string {
  const source = marked.replace("|", "");
  const link = at(marked);
  if (!link) {
    throw new Error("没找到链接");
  }
  return source.slice(0, link.from) + withLink(link, { text: change.text ?? link.text, url: change.url ?? link.url }, inCell) + source.slice(link.to);
}

describe("R-5 在原文里找行内链接", () => {
  it("普通的、带标题的、尖括号里的地址", () => {
    expect(at("见 [设|计](https://a.com/x) 后")).toEqual({ from: 2, to: 23, text: "设计", rawUrl: "https://a.com/x", url: "https://a.com/x", title: "" });
    expect(at('[a|b](x.md "标题")')).toMatchObject({ text: "ab", url: "x.md", title: ' "标题"', from: 0, to: 15 });
    expect(at("[a|b](x.md '标 题' )")).toMatchObject({ url: "x.md", title: " '标 题'" });
    expect(at("[a|b](<a b.md>)")).toMatchObject({ url: "a b.md", rawUrl: "<a b.md>" });
  });

  it("文字里有粗体、行内代码、配对的方括号；地址里有配对的圆括号、转义", () => {
    expect(at("[前**粗|**后 `]` [x] 完](u)")).toMatchObject({ text: "前**粗**后 `]` [x] 完", url: "u" });
    expect(at("[a|](https://zh.wikipedia.org/wiki/甲_(乙))")).toMatchObject({ url: "https://zh.wikipedia.org/wiki/甲_(乙)" });
    expect(at("[a|](x\\(y)")).toMatchObject({ url: "x(y", rawUrl: "x\\(y" });
  });

  it("几个链接挨着时只认鼠标所在的那个；图片不算，套在图片外面的链接算", () => {
    expect(at("[甲](1)[乙|](2)[丙](3)")).toMatchObject({ text: "乙", url: "2" });
    expect(at("![图|](a.png)")).toBeNull();
    expect(at("[![图|](a.png)](https://a.com)")).toMatchObject({ text: "![图](a.png)", url: "https://a.com" });
    expect(at("\\![a|](b)")).toMatchObject({ text: "a", url: "b" });
  });

  it("不是这种写法的认不出：引用式、裸网址、转义的、没写完的、行内代码和标签里的", () => {
    for (const marked of ["[甲|][ref]", "https://a.com/|x", "\\[甲|](u)", "[甲|](u", "[甲|](u v)", "`[甲|](u)`", '<a title="[甲|](u)">']) {
      expect(at(marked), marked).toBeNull();
    }
    // 光标在链接外面
    expect(inlineLinkAt("甲 [乙](u) 丙", 0)).toBeNull();
    expect(inlineLinkAt("甲 [乙](u) 丙", 8)).toBeNull();
  });

  it("链接里不能再有链接：里面的才算", () => {
    expect(at("[外 [内|](1) 外](2)")).toMatchObject({ text: "内", url: "1" });
    expect(at("[外| [内](1) 外](2)")).toBeNull();
  });
});

describe("R-5 在小窗里改文字、地址，写回的原文", () => {
  it("改了哪样换哪样，没改的一字不动（尖括号、转义、标题都留着）", () => {
    expect(edited("见 [旧|文字](https://a.com) 后", { text: "新文字" })).toBe("见 [新文字](https://a.com) 后");
    expect(edited('[a|](<x y.md> "标题")', { text: "b" })).toBe('[b](<x y.md> "标题")');
    expect(edited("[a|](x\\(y)", { text: "b" })).toBe("[b](x\\(y)");
    expect(edited('[前**粗|**后](u "标题")', { url: "v" })).toBe('[前**粗**后](v "标题")');
  });

  it("地址里有空格、没配对的圆括号、尖括号：写在 <…> 里", () => {
    expect(edited("[a|](u)", { url: "a b.md" })).toBe("[a](<a b.md>)");
    expect(edited("[a|](u)", { url: "x(y" })).toBe("[a](<x(y>)");
    expect(edited("[a|](u)", { url: "x_(y)" })).toBe("[a](x_(y))");
    expect(edited("[a|](u)", { url: "a<b>c" })).toBe("[a](<a%3Cb%3Ec>)");
    expect(edited("[a|](u)", { url: "a\\(b" })).toBe("[a](<a\\\\(b>)");
    expect(edited("[a|](u)", { url: "C:\\" })).toBe("[a](C:\\\\)");
    for (const url of ["a b.md", "x(y", "x)y", "a\\(b", "a\\)b", "C:\\", "C:\\a b\\", "文章/甲.md#一 二"]) {
      const source = edited("[a|](u)", { url });
      expect(inlineLinkAt(source, 1), source).toMatchObject({ url, from: 0, to: source.length });
    }
  });

  it("文字里的方括号没配对时转义；结尾的反斜杠不吃掉右方括号；写回去还能认出来", () => {
    expect(edited("[a|](u)", { text: "a]b" })).toBe("[a\\]b](u)");
    expect(edited("[a|](u)", { text: "x[0] 的值" })).toBe("[x[0] 的值](u)");
    expect(edited("[a|](u)", { text: "C:\\" })).toBe("[C:\\\\](u)");
    for (const text of ["a]b", "a[b", "][", "`]` x", "C:\\", "\\]"]) {
      const source = edited("[a|](u)", { text });
      expect(inlineLinkAt(source, 1), source).toMatchObject({ url: "u", from: 0, to: source.length });
    }
  });

  it("表格的格子里：竖线转义，不会分出一格", () => {
    expect(edited("[a|](u)", { text: "x|y" }, true)).toBe("[x\\|y](u)");
    expect(edited("[a|](u)", { url: "a|b" }, true)).toBe("[a](a%7Cb)");
  });
});
