import { describe, expect, it } from "vitest";
import { answerText, type CitedChunk, citeAnswer, webSourcesOf } from "../../src/ai/cite.ts";

const chunk = (path: string, heading: string, text: string, extra: Partial<CitedChunk> = {}): CitedChunk => ({
  path,
  title: path.replace(/\.md$/, ""),
  heading,
  headingNo: heading ? 1 : 0,
  private: false,
  text,
  ...extra,
});

const CHUNKS = [chunk("a.md", "甲", "甲的原文"), chunk("b.md", "乙", "乙的原文", { private: true }), chunk("c.md", "", "丙的原文")];

describe("A-3 引用编号的对照（docs/architecture.md 7.2 节）", () => {
  it("A-3 [n] 对回这一轮的片段；出处按第一次被引用的顺序重新编号，带原文和私有标记", () => {
    const { answer, sources } = citeAnswer("乙说的[2]，甲也说了[1]。再说乙[2]。", CHUNKS);
    expect(answer).toEqual([
      { text: "乙说的", cites: [1] },
      { text: "，甲也说了", cites: [2] },
      { text: "。再说乙", cites: [1] },
      { text: "。", cites: [] },
    ]);
    expect(sources).toEqual([
      { n: 1, path: "b.md", title: "b", heading: "乙", headingNo: 1, private: true, quote: "乙的原文" },
      { n: 2, path: "a.md", title: "a", heading: "甲", headingNo: 1, private: false, quote: "甲的原文" },
    ]);
    expect(answerText(answer)).toBe("乙说的，甲也说了。再说乙。");
  });

  it("A-3 几个标记挨着、逗号分开的都认；Markdown 链接的文字不算", () => {
    const { answer, sources } = citeAnswer("都说了[1][3]，还有[2，3]。见[文档](https://x.test/a)和[1](https://y.test)", CHUNKS);
    expect(answer.map((part) => part.cites)).toEqual([[1, 2], [3, 2], []]);
    expect(answerText(answer)).toBe("都说了，还有。见[文档](https://x.test/a)和[1](https://y.test)");
    expect(sources.map((source) => source.path)).toEqual(["a.md", "c.md", "b.md"]);
  });

  it("A-3 对不上的不是引用，原样留着：区间、下标、超出片段个数的、公式里的；没有片段时一个都不动", () => {
    for (const text of ["范围是 [0, 255]，超出", "在 [1, 3] 之间", "取 arr[0] 和 arr[9]", "向量 $x[1]$ 和 $$y[2] = z[1]$$", "\\(a[1]\\) 与 \\[b[2]\\]", "见[7]，还有[2, 9]"]) {
      expect(citeAnswer(text, CHUNKS), text).toEqual({ answer: [{ text, cites: [] }], sources: [] });
    }
    expect(citeAnswer("都说了[1][2]", [])).toEqual({ answer: [{ text: "都说了[1][2]", cites: [] }], sources: [] });
    // 价钱不是公式，英文单词后面的照样是引用
    const { answer, sources } = citeAnswer("要 $5[1]，另外 $6 给 QUIC[2]。", CHUNKS);
    expect(answerText(answer)).toBe("要 $5，另外 $6 给 QUIC。");
    expect(sources.map((source) => source.path)).toEqual(["a.md", "b.md"]);
  });

  it("A-3 代码里的 [1] 不是引用，原样留着", () => {
    const text = "用 `arr[1]` 取第二个[1]。\n\n```go\nx := list[2]\n```\n\n    indented[3]\n";
    const { answer, sources } = citeAnswer(text, CHUNKS);
    expect(answerText(answer)).toBe("用 `arr[1]` 取第二个。\n\n```go\nx := list[2]\n```\n\n    indented[3]\n");
    expect(sources.map((source) => source.n)).toEqual([1]);
  });

  it("A-3 同一篇、同一个小节的几个片段算一个出处；没有引用时只有一段文字", () => {
    const split = [chunk("a.md", "甲", "前一半"), chunk("a.md", "甲", "后一半")];
    expect(citeAnswer("一[1]二[2]", split).sources).toEqual([{ n: 1, path: "a.md", title: "a", heading: "甲", headingNo: 1, private: false, quote: "前一半" }]);
    expect(citeAnswer("没有引用", CHUNKS)).toEqual({ answer: [{ text: "没有引用", cites: [] }], sources: [] });
    expect(citeAnswer("", CHUNKS)).toEqual({ answer: [{ text: "", cites: [] }], sources: [] });
  });

  it("A-4 AI 搜索的网上出处：回答里的 http、https 链接（代码里的不算），同一个网址只算一次", () => {
    const text = "见 [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293) 和 <https://example.com/a>，再看 [RFC](https://www.rfc-editor.org/rfc/rfc9293)、[本地](docs/a.md)。\n\n`https://code.test/x`";
    expect(webSourcesOf(text)).toEqual([
      { url: "https://www.rfc-editor.org/rfc/rfc9293", title: "RFC 9293" },
      { url: "https://example.com/a", title: "https://example.com/a" },
    ]);
  });
});
