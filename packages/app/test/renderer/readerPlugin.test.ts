import { describe, expect, it } from "vitest";
import { headingDecorations } from "../../src/renderer/features/reader/readerPlugin.ts";
import { code, doc, h, list, p, quote } from "./markoSchema.ts";

describe("R-3、R-9、S-1 正文标题的 id（Marko 2.0 的标题没有 id，按大纲给的标上）", () => {
  it("第 n 个标题节点对第 n 个大纲项：进引用、列表，不进代码；空标题跳过但照样算一个；同名的按大纲给的后缀", () => {
    const document = doc(
      h("标题一"),
      p("正文"),
      quote(h("引用里的标题"), p("引用正文")),
      list([p("列表项"), h("列表里的标题")]),
      h(""),
      h("同名"),
      h("同名"),
      code("## 代码里的不算"),
      h("大纲里没有的"),
    );
    const ids = ["标题一", "引用里的标题", "列表里的标题", "", "同名", "同名-1"];
    // DecorationSet 是棵树：find() 先给外层的，嵌在容器里的在后面，按位置排回文档顺序
    const marked = headingDecorations(document, ids)
      .find()
      .sort((a, b) => a.from - b.from)
      .map((decoration) => ({ id: (decoration.spec as { id: string }).id, text: document.nodeAt(decoration.from)?.textContent }));
    expect(marked).toEqual([
      { id: "标题一", text: "标题一" },
      { id: "引用里的标题", text: "引用里的标题" },
      { id: "列表里的标题", text: "列表里的标题" },
      { id: "同名", text: "同名" },
      { id: "同名-1", text: "同名" },
    ]);
  });

  it("还没有大纲时什么都不标", () => {
    expect(headingDecorations(doc(h("标题"), p("正文")), []).find()).toEqual([]);
  });
});
