import type { Node as PMNode } from "@tiptap/pm/model";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { describe, expect, it } from "vitest";
import { COLUMNS_PLUGIN_KEY, columnsDecorations, columnsPlugin, findColumns } from "../../src/renderer/features/reader/columnsPlugin.ts";
import { at, code, doc, h, list, p, quote } from "./markoSchema.ts";

const OPEN = "{{% columns %}}";
const CLOSE = "{{% /columns %}}";
const twoColumns = () => list([h("图书 {anchor=false}"), p("甲")], [h("工具"), p("乙")]);

/** 装饰加在哪段文字上、加了什么 */
function shown(document: PMNode, decorations: DecorationSet) {
  return decorations
    .find()
    .sort((a, b) => a.from - b.from || b.to - a.to)
    .map((decoration) => {
      const attrs = (decoration as unknown as { type: { attrs: { class?: string; style?: string } } }).type.attrs;
      return `${attrs.class ?? attrs.style}：${document.textBetween(decoration.from, decoration.to, "|")}`;
    });
}

const NOWHERE = { from: 0, to: 0 };

describe("R-11 认出分列", () => {
  it("成对的 columns 短代码之间的无序列表；{{% %}}、{{< >}} 两种写法，ratio 是各列的比例", () => {
    const one = doc(p("开头"), p(OPEN), twoColumns(), p(CLOSE), p("结尾"));
    expect(findColumns(one)).toMatchObject([{ items: [{ ratio: 1 }, { ratio: 1 }] }]);
    const [block] = findColumns(one);
    expect(one.textBetween(block!.open.from, block!.open.to)).toBe(OPEN);
    expect(one.textBetween(block!.close.from, block!.close.to)).toBe(CLOSE);
    expect(block!.items.map((item) => one.textBetween(item.from, item.to, "|"))).toEqual(["图书 {anchor=false}|甲", "工具|乙"]);

    for (const [open, ratios] of [
      ['{{< columns ratio="1:2" >}}', [1, 2]],
      ["{{% columns ratio=1.5:1 %}}", [1.5, 1]],
      ['{{% columns ratio="3" %}}', [3, 1]],
      ['{{% columns class="x" %}}', [1, 1]],
      ["{{%columns%}}", [1, 1]],
    ] as const) {
      expect(findColumns(doc(p(open), twoColumns(), p("{{< /columns >}}")))[0]?.items.map((item) => item.ratio), open).toEqual(ratios);
    }
  });

  it("一篇里可以有几处；别的短代码、没配对的、中间不是（只有）一个无序列表的、嵌在别的块里的不算", () => {
    const block = () => [p(OPEN), twoColumns(), p(CLOSE)];
    expect(findColumns(doc(...block(), p("中间"), ...block()))).toHaveLength(2);
    expect(findColumns(doc(p("{{% details %}}"), twoColumns(), p("{{% /details %}}")))).toEqual([]);
    expect(findColumns(doc(p("{{% columnsx %}}"), twoColumns(), p(CLOSE)))).toEqual([]);
    expect(findColumns(doc(p(OPEN), twoColumns()))).toEqual([]);
    expect(findColumns(doc(p(OPEN), p("不是列表"), p(CLOSE)))).toEqual([]);
    expect(findColumns(doc(p(OPEN), p("多一段"), twoColumns(), p(CLOSE)))).toEqual([]);
    expect(findColumns(doc(p(`${OPEN} 后面还有字`), twoColumns(), p(CLOSE)))).toEqual([]);
    expect(findColumns(doc(quote(...block())))).toEqual([]);
    expect(findColumns(doc(code(OPEN), twoColumns(), code(CLOSE)))).toEqual([]);
  });

  it("列里标题末尾的属性（连同前面的空白），和标题在第几层没关系", () => {
    const document = doc(p(OPEN), list([h("图书 {anchor=false}"), list([h("里层 {#x}")])], [h("工具 {} 不在末尾")]), p(CLOSE), h("外面的 {anchor=false}"));
    expect(findColumns(document)[0]?.attributes.map((range) => document.textBetween(range.from, range.to))).toEqual([" {anchor=false}", " {#x}"]);
  });
});

describe("R-11 分列的装饰", () => {
  const document = doc(p("开头"), p('{{% columns ratio="1:2" %}}'), twoColumns(), p(CLOSE), p("结尾"));

  it("短代码的两行不显示，列表排成列，列按比例，标题的属性不显示", () => {
    expect(shown(document, columnsDecorations(document, NOWHERE))).toEqual([
      'book-shortcode：{{% columns ratio="1:2" %}}',
      "book-columns：图书 {anchor=false}|甲|工具|乙",
      "flex-grow: 1：图书 {anchor=false}|甲",
      "book-attr： {anchor=false}",
      "flex-grow: 2：工具|乙",
      `book-shortcode：${CLOSE}`,
    ]);
  });

  it("光标（选区）到了短代码那一行、标题的属性：显示出来，可以改", () => {
    const open = at(document, "columns ratio");
    expect(shown(document, columnsDecorations(document, { from: open, to: open }))[0]).toBe('book-shortcode active：{{% columns ratio="1:2" %}}');
    const close = at(document, "{{% /columns", 2);
    expect(shown(document, columnsDecorations(document, { from: close, to: close })).at(-1)).toBe(`book-shortcode active：${CLOSE}`);
    const attribute = at(document, "{anchor=false}");
    const inAttribute = shown(document, columnsDecorations(document, { from: attribute, to: attribute }));
    expect(inAttribute.some((line) => line.startsWith("book-attr"))).toBe(false);
    expect(inAttribute[0]).toBe('book-shortcode：{{% columns ratio="1:2" %}}');
    // 挨着的两段里的光标不算在短代码那一行里
    const before = at(document, "开头", 2);
    expect(shown(document, columnsDecorations(document, { from: before, to: before }))[0]).toBe('book-shortcode：{{% columns ratio="1:2" %}}');
  });

  it("按住鼠标期间选区变了不换，松开才换；文字改了马上换", () => {
    const plugin = columnsPlugin();
    let state = EditorState.create({ doc: document, selection: TextSelection.create(document, 1), plugins: [plugin] });
    const firstLine = () => shown(state.doc, COLUMNS_PLUGIN_KEY.getState(state)!.decorations)[0];
    const select = (pos: number) => {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    };
    const open = at(document, "columns ratio");
    select(open);
    expect(firstLine()).toContain("book-shortcode active");
    select(1);
    expect(firstLine()).not.toContain("active");

    state = state.apply(state.tr.setMeta(COLUMNS_PLUGIN_KEY, true));
    select(open);
    expect(firstLine()).not.toContain("active");
    state = state.apply(state.tr.setMeta(COLUMNS_PLUGIN_KEY, false));
    expect(firstLine()).toContain("book-shortcode active");

    // 短代码改坏了：不再是分列
    state = state.apply(state.tr.insertText("X", at(state.doc, "columns ratio"), at(state.doc, "columns ratio", 7)));
    expect(COLUMNS_PLUGIN_KEY.getState(state)!.decorations.find()).toEqual([]);
  });
});
