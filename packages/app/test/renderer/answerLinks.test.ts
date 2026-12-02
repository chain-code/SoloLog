import MarkdownIt from "markdown-it";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ openExternal: vi.fn(async () => undefined) }));
vi.mock("../../src/renderer/api/index.ts", () => ({ api: { shell: { openExternal: { mutate: mocks.openExternal } } } }));

const { onAnswerLinkClick } = await import("../../src/renderer/features/assistant/answerLinks.ts");

/** 点了回答里的一个链接：href 是 markdown-it 排版出来的（和界面一样），返回交给了哪里 */
function click(markdown: string, cite?: string) {
  const href = /href="([^"]*)"/.exec(new MarkdownIt().renderInline(markdown))?.[1]?.replace(/&amp;/g, "&") ?? "";
  const link = { dataset: cite ? { cite } : {}, getAttribute: () => href };
  const event = { target: { closest: () => link }, preventDefault: vi.fn() } as unknown as MouseEvent;
  const onDoc = vi.fn();
  const onCite = vi.fn();
  mocks.openExternal.mockClear();
  onAnswerLinkClick(event, { onDoc, onCite });
  return { onDoc, onCite, opened: mocks.openExternal.mock.calls.map((call) => (call as unknown[])[0]), prevented: (event.preventDefault as ReturnType<typeof vi.fn>).mock.calls.length > 0 };
}

describe("回答里的链接（A-3）", () => {
  it("A-3 指向文章的链接（路径相对 docs/）打开那篇，带上小节；空格、中文、尖括号的写法都认", () => {
    expect(click("[共识算法](chain/consensus.md#拜占庭容错)").onDoc).toHaveBeenCalledWith("chain/consensus.md", "拜占庭容错");
    expect(click("[笔记](<示例 demo/另一篇 文章.md>)").onDoc).toHaveBeenCalledWith("示例 demo/另一篇 文章.md", "");
    expect(click("[编码过的](go/%E5%B9%B6%E5%8F%91.md)").onDoc).toHaveBeenCalledWith("go/并发.md", "");
  });

  it("A-3 网址交给系统浏览器；页面一律不跟着跳；跑出 docs/ 的、不是 .md 的不打开；以前的回答里的引用编号交给 onCite", () => {
    const web = click("[文档](https://example.com/a?b=1&c=2)");
    expect(web.opened).toEqual([{ url: "https://example.com/a?b=1&c=2" }]);
    expect(web.onDoc).not.toHaveBeenCalled();
    expect(web.prevented).toBe(true);
    for (const markdown of ["[外面](../outside.md)", "[图](images/a.png)", "[本页](#小节)"]) {
      const result = click(markdown);
      expect([result.onDoc.mock.calls.length, result.opened.length], markdown).toEqual([0, 0]);
      expect(result.prevented).toBe(true);
    }
    expect(click("[1](#cite-1)", "1").onCite).toHaveBeenCalledWith(1);
  });
});
