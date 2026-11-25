import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { withoutImages } from "../../src/ai/conversations.ts";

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
