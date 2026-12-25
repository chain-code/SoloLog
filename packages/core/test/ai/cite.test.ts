import { describe, expect, it } from "vitest";
import { rebaseNoteLinks } from "../../src/vault/noteLinks.ts";
import { answerText } from "../../src/ai/cite.ts";

describe("A-3、A-6 回答里的引用（docs/architecture.md 7.2、7.4 节）", () => {
  it("A-3 回答的文字不带以前的引用标记（追问时用）", () => {
    expect(
      answerText([
        { text: "乙说的", cites: [1] },
        { text: "，甲也说了", cites: [2] },
        { text: "。", cites: [] },
      ]),
    ).toBe("乙说的，甲也说了。");
  });

  it("A-6 指向文章的链接按新文章所在的目录改写；小节留着；网址、站内绝对路径、不是 .md 的不动", () => {
    const text = "见 [并发](go/goroutine.md#调度)、[共识](chain/consensus.md)、[官网](https://go.dev/a.md)、[站内](/docs/x.md)、[图](images/a.png)、[本文](#小节)。";
    expect(rebaseNoteLinks(text, "收集箱")).toBe(
      "见 [并发](../go/goroutine.md#调度)、[共识](../chain/consensus.md)、[官网](https://go.dev/a.md)、[站内](/docs/x.md)、[图](images/a.png)、[本文](#小节)。",
    );
    // 存进同一个目录、根层
    expect(rebaseNoteLinks("[并发](go/goroutine.md)", "go")).toBe("[并发](goroutine.md)");
    expect(rebaseNoteLinks("[并发](go/goroutine.md)", "")).toBe("[并发](go/goroutine.md)");
  });

  it("A-6 尖括号、百分号编码的地址先解码；改写后空格、括号、#、%、? 编码，不用尖括号（存的时候 < 会写成 &lt;）", () => {
    expect(rebaseNoteLinks("[笔记](<lang/C 语言 笔记 (1).md>)", "收集箱")).toBe("[笔记](../lang/C%20语言%20笔记%20%281%29.md)");
    // 文件名里的 # 要写成 %23（# 后面是小节），改写后还是 %23
    expect(rebaseNoteLinks("[笔记](lang/C%23%20笔记.md#委托)", "收集箱")).toBe("[笔记](../lang/C%23%20笔记.md#委托)");
    expect(rebaseNoteLinks("[笔记](go/%E5%B9%B6%E5%8F%91.md \"标题\")", "收集箱")).toBe('[笔记](../go/并发.md "标题")');
    // 小节里的空格编码，已经编码过的不再编码
    expect(rebaseNoteLinks("[x](<a/b.md#Go 并发>) [y](a/b.md#%E8%B0%83%E5%BA%A6)", "c")).toBe("[x](../a/b.md#Go%20并发) [y](../a/b.md#%E8%B0%83%E5%BA%A6)");
  });

  it("A-6 代码里的、跑出 docs/ 的、解码不了的不动", () => {
    const text = "用 `[a](go/a.md)` 写。\n\n```md\n[b](go/b.md)\n```\n\n[外面](../outside.md) [坏的](go/%E5.md)";
    expect(rebaseNoteLinks(text, "收集箱")).toBe(text);
  });
});
