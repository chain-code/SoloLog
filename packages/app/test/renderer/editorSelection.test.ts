import { AllSelection, EditorState, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { readSelection } from "../../src/renderer/shell/editorSelection.ts";
import { at, doc, h, list, p } from "./markoSchema.ts";

const sample = doc(p("第一段正文。"), p("第二段正文。"), h("小节标题"), list([p("列表项的话")]), p("最后一段。"));

function select(from: number, to = from): EditorState {
  return EditorState.create({ doc: sample, selection: TextSelection.create(sample, from, to) });
}

describe("A-4 划词菜单取选中的文字（Marko 2.0 的编辑器）", () => {
  it("A-4 一个段落里：取到的就是原文，带前后文", () => {
    const selection = readSelection(select(at(sample, "第一段"), at(sample, "第一段", 3)));
    expect(selection).toMatchObject({ text: "第一段", before: "" });
    expect(selection?.after.startsWith("正文。\n\n第二段正文。")).toBe(true);
  });

  it("A-4 跨了标题、列表这些块也能取，块之间空一行", () => {
    const selection = readSelection(select(at(sample, "第二段", 3), at(sample, "列表项", 3)));
    expect(selection?.text).toBe("正文。\n\n小节标题\n\n列表项");
    const all = readSelection(EditorState.create({ doc: sample, selection: new AllSelection(sample) }));
    expect(all?.text.startsWith("第一段正文。\n\n第二段正文。")).toBe(true);
  });

  it("A-4 前后文最多取 contextChars 字", () => {
    const long = doc(p(`${"前".repeat(20)}中间${"后".repeat(20)}`));
    const from = at(long, "中间");
    const selection = readSelection(EditorState.create({ doc: long, selection: TextSelection.create(long, from, from + 2) }), 5);
    expect(selection).toEqual({ text: "中间", before: "前".repeat(5), after: "后".repeat(5) });
  });

  it("A-4 没选中、只选中空白时不算选中了文字", () => {
    expect(readSelection(select(at(sample, "第一段")))).toBeNull();
    const spaced = doc(p("前面   后面"));
    const from = at(spaced, "   ");
    expect(readSelection(EditorState.create({ doc: spaced, selection: TextSelection.create(spaced, from, from + 3) }))).toBeNull();
  });
});
