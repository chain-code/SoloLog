import { afterEach, describe, expect, it, vi } from "vitest";
import { isOpenClick, sourceIn } from "../../src/renderer/features/reader/linkPlugin.ts";
import { p, schema } from "./markoSchema.ts";

/** 段落的原文是 source，链接的文字 shown（默认就是显示的文字）从 offset 开始；段落的第一个字在文档里的位置是 100 */
function find(source: string, text: string, href: string, options: { isLink?: boolean; block?: "tableCell" } = {}) {
  const block = options.block ? schema.node(options.block, null, [schema.text(source)]) : p(source);
  return sourceIn(block, 100, source.indexOf(text), { text, href, isLink: options.isLink ?? true });
}

describe("R-5 链接在文档里的原文", () => {
  it("行内链接：整个 [文字](地址) 的范围；标题、列表、引用里的一样（都是文本块）", () => {
    expect(find("见 [设计](https://a.com/x) 后", "设计", "https://a.com/x")).toMatchObject({
      kind: "inline",
      from: 102,
      to: 123,
      inCell: false,
      link: { text: "设计", url: "https://a.com/x" },
    });
  });

  it("同一段里有两个一样的链接：按位置认", () => {
    const source = "[甲](u) 和 [甲](u)";
    const block = p(source);
    const second = source.lastIndexOf("甲");
    expect(sourceIn(block, 100, second, { text: "甲", href: "u", isLink: true })).toMatchObject({ from: 100 + second - 1, to: 100 + source.length });
  });

  it("表格的格子里：记下来，写回时竖线要转义", () => {
    expect(find("[甲](u)", "甲", "u", { block: "tableCell" })).toMatchObject({ kind: "inline", inCell: true });
  });

  it("裸网址、尖括号里的、邮箱：只有地址那一段", () => {
    expect(find("见 https://a.com/x 后", "https://a.com/x", "https://a.com/x")).toEqual({ kind: "bare", from: 102, to: 117, url: "https://a.com/x" });
    expect(find("<https://a.com>", "https://a.com", "https://a.com")).toEqual({ kind: "bare", from: 101, to: 114, url: "https://a.com" });
    expect(find("写给 a@b.com", "a@b.com", "mailto:a@b.com")).toEqual({ kind: "bare", from: 103, to: 110, url: "a@b.com" });
    expect(find("去 www.a.com 看", "www.a.com", "http://www.a.com")).toMatchObject({ kind: "bare", url: "www.a.com" });
  });

  it("引用式、<a href> 标签：只有位置", () => {
    expect(find("[甲][ref]", "甲", "https://a.com")).toEqual({ kind: "other", pos: 101 });
    expect(find('<a href="u">甲</a>', "甲", "u", { isLink: false })).toEqual({ kind: "other", pos: 112 });
  });
});

describe("R-5 哪些单击是打开链接", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const click = (init: Partial<MouseEvent>) => isOpenClick({ button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...init } as MouseEvent);

  it("左键单击、按着 Ctrl（⌘）的；按着 Alt、Shift 的不算，右键、中键不算", () => {
    expect(click({})).toBe(true);
    expect(click({ ctrlKey: true })).toBe(true);
    expect(click({ metaKey: true })).toBe(true);
    for (const init of [{ altKey: true }, { shiftKey: true }, { ctrlKey: true, shiftKey: true }, { button: 1 }, { button: 2 }]) {
      expect(click(init), JSON.stringify(init)).toBe(false);
    }
  });

  it("macOS 上按着 Control 的单击是右键菜单，不打开", () => {
    vi.stubGlobal("window", { sololog: { platform: "darwin" } });
    expect(click({ ctrlKey: true })).toBe(false);
    expect(click({ metaKey: true })).toBe(true);
  });
});
