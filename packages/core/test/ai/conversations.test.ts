import { writeFile } from "node:fs/promises";
import path from "node:path";
import MarkdownIt from "markdown-it";
import { afterEach, describe, expect, it } from "vitest";
import { answerMarkdown, type ConversationFile, conversationMarkdown, ConversationStore, newId, withoutImages } from "../../src/ai/conversations.ts";
import type { AiTurn } from "../../src/contract/ai.ts";
import { silentLogger } from "../../src/logger.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

/** 和阅读视图（Marko）一样认 HTML 的渲染 */
const render = (source: string) => new MarkdownIt({ html: true }).render(withoutImages(source));
/**
 * 渲染出来的 HTML 里会自己去请求地址的东西：Markdown 排版生成的标签以外的任何标签，或者标签上的 style、src 这类属性
 * （文字里出现的「url(」「<img」已经转义成文字，不算）
 */
const LOADS = /<(?!\/?(?:p|a|code|pre|br|em|strong|ul|ol|li|h[1-6]|blockquote|hr)\b)[a-z]|<[a-z][^>]*\s(?:style|src|srcset|poster|background)=/i;

describe("存为文章（A-6、X-6）", () => {
  it("回答里的图片存进文章前写成链接、HTML 只当文字（阅读视图不会去请求）；看到的文字不变；代码里的原样", () => {
    const source = [
      "看图：![示意](http://x.test/leak?q=1)，Hello![1]，a < b",
      '<img src="http://x.test/a.png">',
      "行内的 `![代码](x)` 和 `<b>` 不动",
      "```",
      "![块里](x)",
      "```",
    ].join("\n");
    const saved = withoutImages(source);
    const html = new MarkdownIt({ html: true }).render(saved);
    expect(html).not.toMatch(LOADS);
    expect(html).toContain('!<a href="http://x.test/leak?q=1">示意</a>');
    expect(html).toContain("Hello![1]，a &lt; b");
    expect(html).toContain("&lt;img src=");
    expect(saved).toContain("行内的 `![代码](x)` 和 `<b>` 不动");
    expect(saved).toContain("```\n![块里](x)\n```");
    // 已经处理过的再处理一次不变；原来就转义了的不再转义
    expect(withoutImages(saved)).toBe(saved);
    expect(withoutImages("1 \\< 2")).toBe("1 \\< 2");
  });

  it("X-6 各种会自己加载的写法都挡住（M6 复核找出来的）", () => {
    const cases = [
      "看图 ![x](http://evil.test/0.png)",
      // 前面是转义过的反斜杠：! 没被转义
      "看图 \\\\![x](http://evil.test/1.png)",
      // 反引号个数对不上：不是行内代码
      "看图 `![x](http://evil.test/2.png)``",
      // 缩进 4 格的 ``` 是缩进代码块里的文字，下一行不在代码里
      "    ```\n![x](http://evil.test/3.png)",
      '<svg><image href="http://evil.test/4.png"/></svg>',
      '<p style="background-image:url(http://evil.test/5.png)">x</p>',
      '<picture><source srcset="http://evil.test/6.png"></picture>',
      '<video poster="http://evil.test/7.png"></video>',
      // 引用式的图片
      "![x][r]\n\n[r]: http://evil.test/8.png",
    ];
    for (const source of cases) {
      expect(render(source), source).not.toMatch(LOADS);
    }
  });
});

function turn(extra: Partial<AiTurn> = {}): AiTurn {
  return {
    id: newId(),
    question: "PBFT 是什么",
    mode: "ask",
    at: 1_800_000_000_000,
    // 以前的对话：回答分段带引用编号，有出处
    answer: [
      { text: "一种共识算法", cites: [1] },
      { text: "。", cites: [] },
    ],
    sources: [{ n: 1, path: "chain/共识 算法.md", title: "共识算法", heading: "拜占庭容错", headingNo: 1, private: false, quote: "原文" }],
    webSources: [],
    usage: { input: 10, output: 5 },
    tool: "claude",
    stopped: false,
    ...extra,
  };
}

describe("对话记录（A-11，docs/architecture.md 7.4 节）", () => {
  afterEach(cleanupTempDirs);

  it("A-11 格式 v2：存下、列出、读回；别的版本的文件跳过，记一条日志，不在列表里", async () => {
    const dir = await tempDir("conversations");
    const warnings: string[] = [];
    const logger = { ...silentLogger, warn: (message: string) => warnings.push(message) };
    const now = Date.now();
    const conversation: ConversationFile = { version: 2, id: newId(now), title: "PBFT 是什么", createdAt: now, updatedAt: now, turns: [turn()] };
    await new ConversationStore(dir, logger).save(conversation);
    const old = newId(now - 1000);
    await writeFile(path.join(dir, `${old}.json`), JSON.stringify({ version: 1, id: old, title: "以前的", messages: [], turns: [] }));
    await writeFile(path.join(dir, "坏的.json"), "{");
    const store = new ConversationStore(dir, logger);
    expect(await store.list()).toEqual([{ id: conversation.id, title: "PBFT 是什么", updatedAt: now }]);
    expect(warnings.some((message) => message.includes("不是这一版的格式") && message.includes(old))).toBe(true);
    expect(warnings.some((message) => message.includes("读不出来"))).toBe(true);
    expect(await store.get(conversation.id)).toEqual(conversation);
    await expect(store.get(old)).rejects.toMatchObject({ code: "not_found" });
    await expect(store.get("../外面")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("A-6 存为文章的正文：问题作二级标题、引用的那段放引用块；回答里指向文章的链接按存到的目录改写，网址不动，不另列出处", () => {
    const now = Date.now();
    const conversation: ConversationFile = {
      version: 2,
      id: newId(now),
      title: "x",
      createdAt: now,
      updatedAt: now,
      turns: [
        turn({
          question: "PBFT 能容忍多少",
          quote: { text: "拜占庭", title: "共识算法" },
          answer: [{ text: "三分之一，见 [共识算法](<chain/共识 算法.md#拜占庭容错>)和 [论文](https://example.com/pbft.pdf)。", cites: [] }],
          sources: [],
          webSources: [],
        }),
      ],
    };
    const markdown = conversationMarkdown(conversation, { sectionPath: "收集箱" });
    expect(markdown).toContain(
      "## PBFT 能容忍多少\n\n> 拜占庭\n\n三分之一，见 [共识算法](../chain/共识%20算法.md#拜占庭容错)和 [论文](https://example.com/pbft.pdf)。",
    );
    expect(markdown).not.toContain("出处");
  });

  it("A-6 以前的对话存为文章：引用标记写成 [n]、出处是相对链接；AI 搜索的网上出处写网址", () => {
    const now = Date.now();
    const conversation: ConversationFile = {
      version: 2,
      id: newId(now),
      title: "x",
      createdAt: now,
      updatedAt: now,
      turns: [
        turn({ question: "它是什么", quote: { text: "拜占庭\n将军", title: "共识算法" } }),
        turn({
          question: "",
          mode: "search",
          quote: { text: "TCP 三次握手", title: "网络" },
          answer: [{ text: "见 [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293)。", cites: [] }],
          sources: [],
          webSources: [{ url: "https://en.wikipedia.org/wiki/Handshake_(computing)", title: "Handshake [wiki]" }],
        }),
      ],
    };
    const markdown = conversationMarkdown(conversation, { sectionPath: "收集箱" });
    expect(markdown).toContain("## 它是什么\n\n> 拜占庭\n> 将军\n\n一种共识算法[1]。");
    expect(markdown).toContain("1. [共识算法 › 拜占庭容错](<../chain/共识 算法.md>)");
    expect(markdown).toContain("## AI 搜索：TCP 三次握手\n\n> TCP 三次握手\n\n见 [RFC 9293](https://www.rfc-editor.org/rfc/rfc9293)。");
    expect(markdown).toContain("网上的出处：\n\n- [Handshake wiki](<https://en.wikipedia.org/wiki/Handshake_(computing)>)");
    expect(() => conversationMarkdown(conversation, { turnId: "没有", sectionPath: "" })).toThrow("找不到这一轮对话");
  });

  it("X-6 小标题、出处的文字里的 HTML、图片只当文字：打开存成的文章不会去请求模型给的地址", () => {
    const now = Date.now();
    const image = '<img src="https://evil.test/?q=secret">';
    const conversation: ConversationFile = {
      version: 2,
      id: newId(now),
      title: "x",
      createdAt: now,
      updatedAt: now,
      turns: [
        turn({
          question: `${image} 和 ![图](https://evil.test/q) 是什么`,
          mode: "search",
          answer: [{ text: "见下面。", cites: [1] }],
          sources: [{ n: 1, path: "a.md", title: `标题${image}`, heading: "小节`<b>", headingNo: 1, private: false, quote: "原文" }],
          webSources: [
            { url: "https://a.test/", title: image },
            { url: "https://b.test/", title: "\\<img src=x>" },
            { url: "https://c.test/", title: "反斜杠结尾\\" },
          ],
        }),
      ],
    };
    const markdown = conversationMarkdown(conversation, { sectionPath: "" });
    expect(markdown).not.toMatch(/<img|<b>|(^|[^\\])!\[/);
    expect(markdown).toContain("- [&lt;img src=\"https://evil.test/?q=secret\">](https://a.test/)");
    expect(markdown).toContain("- [&lt;img src=x>](https://b.test/)");
    expect(markdown).toContain("- [反斜杠结尾](https://c.test/)");
  });

  it("A-12 复制回答：和存为文章同一套写法，没有小标题；指向文章的链接还是相对 docs/（尖括号包着的编码掉，不被转义的 < 弄断）；以前的对话写成 [n]、列出处", () => {
    const answer = [
      "见 [共识算法](<chain/共识 算法.md#拜占庭容错>)、[论文](https://example.com/pbft.pdf)、![图](https://evil.test/q) 和 <b>粗</b>：",
      "",
      "```html",
      "<b>代码里的原样</b>",
      "```",
    ].join("\n");
    expect(answerMarkdown(turn({ answer: [{ text: answer, cites: [] }], sources: [] }), "")).toBe(
      [
        "见 [共识算法](chain/共识%20算法.md#拜占庭容错)、[论文](https://example.com/pbft.pdf)、\\![图](https://evil.test/q) 和 &lt;b>粗&lt;/b>：",
        "",
        "```html",
        "<b>代码里的原样</b>",
        "```",
      ].join("\n"),
    );
    expect(answerMarkdown(turn(), "")).toBe("一种共识算法[1]。\n\n出处：\n\n1. [共识算法 › 拜占庭容错](<chain/共识 算法.md>)");
  });
});
