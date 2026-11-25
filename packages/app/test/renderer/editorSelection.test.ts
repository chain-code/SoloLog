import { AllSelection, EditorState, NodeSelection, TextSelection } from "@tiptap/pm/state";
import { describe, expect, it } from "vitest";
import { fitResult, readSelection, selectionProblem } from "../../src/renderer/shell/editorSelection.ts";
import { at, code, doc, h, list, p, quote, table } from "./markoSchema.ts";

const sample = doc(
  p("第一段正文。"),
  p("第二段正文。"),
  h("小节标题"),
  list([p("列表项的话")]),
  quote(p("引用里的话")),
  table(["格子甲", "格子乙"]),
  code("let x = 1"),
  p("最后一段。"),
);

function select(from: number, to = from): EditorState {
  return EditorState.create({ doc: sample, selection: TextSelection.create(sample, from, to) });
}

describe("A-4 写作辅助的选区（Marko 2.0 的编辑器）", () => {
  it("一个段落里：取到的就是原文，块是最外层的正文", () => {
    const selection = readSelection(select(at(sample, "第一段"), at(sample, "第一段", 3)));
    expect(selection).toMatchObject({ text: "第一段", block: "paragraphs" });
    expect(selection?.after.startsWith("正文。\n\n第二段正文。")).toBe(true);
  });

  it("连着的几段最外层正文可以一起选，块之间空一行", () => {
    const selection = readSelection(select(at(sample, "第一段", 3), at(sample, "第二段", 3)));
    expect(selection).toMatchObject({ text: "正文。\n\n第二段", block: "paragraphs" });
  });

  it("跨了标题、列表这些块的不能用（按文字取会丢掉块的语法），写明原因", () => {
    const state = select(at(sample, "第二段"), at(sample, "小节"));
    expect(readSelection(state)).toBeNull();
    expect(selectionProblem(state, false)).toContain("跨了标题、列表、表格、代码");
    expect(selectionProblem(select(at(sample, "小节"), at(sample, "列表项", 2)), false)).toContain("跨了");
  });

  it("标题、表格的格子、列表和引用里的段落：各自的块", () => {
    expect(readSelection(select(at(sample, "小节"), at(sample, "小节", 2)))?.block).toBe("heading");
    expect(readSelection(select(at(sample, "格子甲"), at(sample, "格子甲", 2)))?.block).toBe("cell");
    expect(readSelection(select(at(sample, "列表项"), at(sample, "列表项", 3)))?.block).toBe("nested");
    expect(readSelection(select(at(sample, "引用"), at(sample, "引用", 2)))?.block).toBe("nested");
  });

  it("代码类的块里不能用", () => {
    expect(selectionProblem(select(at(sample, "let"), at(sample, "let", 3)), false)).toContain("代码");
    expect(selectionProblem(select(at(sample, "let")), true)).toContain("代码");
  });

  it("全选、选中整个节点不是文字选区，不能用", () => {
    const all = EditorState.create({ doc: sample, selection: new AllSelection(sample) });
    expect(selectionProblem(all, false)).toContain("放好光标");
    expect(selectionProblem(all, true)).toContain("放好光标");
    const codePos = at(sample, "let") - 1;
    const node = EditorState.create({ doc: sample, selection: NodeSelection.create(sample, codePos) });
    expect(readSelection(node)).toBeNull();
  });

  it("只选中空白不算选中了文字（core 要选区去掉空白后不空）；插入类的照样能用", () => {
    const spaced = doc(p("前面   后面"));
    const from = at(spaced, "   ");
    const state = EditorState.create({ doc: spaced, selection: TextSelection.create(spaced, from, from + 3) });
    expect(selectionProblem(state, false)).toBe("先在正文里选中一段文字");
    expect(selectionProblem(state, true)).toBeNull();
  });

  it("替换类的动作要选中文字；插入类的只看选区末尾的光标", () => {
    expect(selectionProblem(select(at(sample, "第一段")), false)).toBe("先在正文里选中一段文字");
    const cursor = readSelection(select(at(sample, "第一段", 3)), { collapse: true });
    expect(cursor).toMatchObject({ text: "", block: "paragraphs" });
    // 从正文选到标题：替换不行，插入按选区末尾（在标题里）
    const across = select(at(sample, "第二段"), at(sample, "小节", 2));
    expect(selectionProblem(across, false)).not.toBeNull();
    expect(readSelection(across, { collapse: true })).toMatchObject({ text: "", block: "heading", from: at(sample, "小节", 2) });
  });
});

describe("A-4 结果按选区所在的块规整", () => {
  it("最外层的正文原样：有空行就是几段", () => {
    expect(fitResult("甲\n\n乙", "paragraphs")).toBe("甲\n\n乙");
  });

  it("标题、列表和引用里的段落合成一行", () => {
    expect(fitResult("  甲\n\n乙\n丙  ", "heading")).toBe("甲 乙 丙");
    expect(fitResult("甲\n\n- 乙", "nested")).toBe("甲 - 乙");
  });

  it("表格的格子合成一行，没转义的 | 转义（已经转义的不动，前面是两个反斜杠的仍要转义）", () => {
    expect(fitResult("a|b\n\nc", "cell")).toBe("a\\|b c");
    expect(fitResult("a\\|b", "cell")).toBe("a\\|b");
    expect(fitResult("a\\\\|b", "cell")).toBe("a\\\\\\|b");
    expect(fitResult("|开头||", "cell")).toBe("\\|开头\\|\\|");
  });
});
