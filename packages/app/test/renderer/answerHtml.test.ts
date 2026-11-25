import MarkdownIt from "markdown-it";
import { describe, expect, it } from "vitest";
import { answerSource, renderMarkdown, withCiteMarks } from "../../src/renderer/features/assistant/answerHtml.ts";

describe("回答的渲染（A-3）", () => {
  it("A-3 每段文字后面接引用编号，排版后换成上标链接；Markdown 照常排版，回答里的 HTML 不执行", () => {
    const source = answerSource([
      { text: "## 结论\n\nPBFT ", cites: [] },
      { text: "能容忍三分之一的恶意节点", cites: [1, 2] },
      { text: "。<script>alert(1)</script>", cites: [] },
    ]);
    const html = withCiteMarks(new MarkdownIt({ html: false }).render(source));
    expect(html).toContain("<h2>结论</h2>");
    expect(html).toContain('能容忍三分之一的恶意节点<sup class="cite"><a href="#cite-1" data-cite="1">1</a></sup><sup class="cite"><a href="#cite-2" data-cite="2">2</a></sup>');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("");
  });

  it("X-6 回答里的图片不显示：不生成 <img>（会自动去请求模型给的地址），写成链接文字，点了才打开", () => {
    const html = renderMarkdown("看这张图：![示意](http://127.0.0.1:9/leak?q=%E7%A7%81%E6%9C%89)");
    expect(html).not.toContain("<img");
    expect(html).toContain('<a href="http://127.0.0.1:9/leak?q=%E7%A7%81%E6%9C%89">示意</a>');
  });
});
