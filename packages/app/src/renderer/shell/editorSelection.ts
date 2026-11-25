import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, TextSelection } from "@tiptap/pm/state";

/**
 * 编辑器里的选区（A-4，docs/architecture.md 7.3 节）。Marko 2.0 的编辑器是 Tiptap（ProseMirror），正文组件的 editor()
 * 给出实例（ReaderView 转出来）。
 *
 * - 取：文本块（段落、标题、表格的格子）的内容就是 Markdown 原文（行内的标记 `**`、链接……也在文字里，Marko 只是显示时
 *   藏起来），所以按文档里的文字取选区和前后文，块之间空一行。块自己的语法（标题的 `##`、列表的 `- `、代码的围栏、
 *   表格的 `|`）不在文字里，所以只认两种选区：一个文本块里的文字，或者连着的几段最外层的正文——这时取到的就是原文。
 *   跨了别的块、全选、选中整个节点或几个格子时不能用（selectionProblem 写明原因）；代码、公式、图表里也不用。
 * - 写回：用 Marko 自己的命令 insertText（它的 commands/extension.ts）把选区那段原文换成结果，再由它按 Markdown 解析；
 *   进撤销历史。结果先按选区所在的块规整（fitResult）：标题、格子、列表和引用里的段落只能是一行。
 *   不直接发 ProseMirror 的替换事务：跨块替换时 Marko 的插件会出错。
 * - 位置是 ProseMirror 的位置（不是 Markdown 原文的偏移），核对、写回都用它。
 */

/** 选区所在的块：最外层的正文段落（一段或连着的几段）、标题、表格的格子、列表引用这些容器里的段落 */
export type BlockKind = "paragraphs" | "heading" | "cell" | "nested";

export interface EditorSelection {
  from: number;
  to: number;
  text: string;
  /** 选区前后的上下文（交给模型的前后文） */
  before: string;
  after: string;
  block: BlockKind;
}

/** Marko 加到 Tiptap 上的命令（库的类型声明里没有） */
interface MarkoCommands {
  /** 把选区那段 Markdown 原文换成 value（没有选中时插在光标处），按 Markdown 重新解析 */
  insertText(value: string): boolean;
}

/** 块之间：空一行（同 Markdown）；块里的叶子节点：换行 */
const BLOCK_SEPARATOR = "\n\n";
const LEAF_TEXT = "\n";
/** Marko 的表格格子（prosemirror-tables 的节点，内容是行内原文） */
const CELLS = new Set(["tableCell", "tableHeader"]);

function textBetween(doc: PMNode, from: number, to: number): string {
  return doc.textBetween(from, to, BLOCK_SEPARATOR, LEAF_TEXT);
}

/** [from, to] 在哪种块里；代码类的块（代码、公式、图表、HTML……）是 "code"；跨了不是最外层段落的块是 null */
function blockOf(doc: PMNode, from: number, to: number): BlockKind | "code" | null {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if ($from.sameParent($to) && $from.parent.isTextblock) {
    const block = $from.parent;
    if (block.type.spec.code) {
      return "code";
    }
    if (block.type.name === "heading") {
      return "heading";
    }
    if (CELLS.has(block.type.name)) {
      return "cell";
    }
    return $from.depth === 1 && block.type.name === "paragraph" ? "paragraphs" : "nested";
  }
  if ($from.depth !== 1 || $to.depth !== 1) {
    return null;
  }
  for (let index = $from.index(0); index <= $to.index(0); index += 1) {
    if (doc.child(index).type.name !== "paragraph") {
      return null;
    }
  }
  return "paragraphs";
}

/**
 * 现在的选区能不能做这个动作；不能时给原因（菜单里灰着显示）。collapse：插入类的动作（续写、总结全文）只看选区末尾的光标。
 * 全选、选中整个图片或图表、选中几个格子都不是文字选区；只选中空白也不算选中了文字（core 要选区去掉空白后不空）
 */
export function selectionProblem(state: EditorState, collapse: boolean): string | null {
  const { selection, doc } = state;
  if (!(selection instanceof TextSelection)) {
    return "先在正文里点一下，放好光标或者选中一段文字";
  }
  if (!collapse && !textBetween(doc, selection.from, selection.to).trim()) {
    return "先在正文里选中一段文字";
  }
  const block = collapse ? blockOf(doc, selection.to, selection.to) : blockOf(doc, selection.from, selection.to);
  if (block === "code") {
    return "光标在代码、公式、图表这类块里：AI 写作只改正文";
  }
  if (block === null) {
    return "选区跨了标题、列表、表格、代码这些块：只能选一个段落、标题里的文字，或者连着的几段正文";
  }
  return null;
}

/**
 * 选区和它前后的上下文；选区不能用时是 null（原因见 selectionProblem）。collapse：只要光标（插入类的动作——续写、
 * 总结全文——结果插在光标处，选中了文字也不替换它，光标取选区的末尾）
 */
export function readSelection(state: EditorState, options: { collapse?: boolean; contextChars?: number } = {}): EditorSelection | null {
  const collapse = options.collapse ?? false;
  if (selectionProblem(state, collapse) !== null) {
    return null;
  }
  const contextChars = options.contextChars ?? 1_500;
  const { selection, doc } = state;
  const to = selection.to;
  const from = collapse ? to : selection.from;
  const block = blockOf(doc, from, to);
  if (block === null || block === "code") {
    return null;
  }
  return {
    from,
    to,
    text: textBetween(doc, from, to),
    before: textBetween(doc, 0, from).slice(-contextChars),
    after: textBetween(doc, to, doc.content.size).slice(0, contextChars),
    block,
  };
}

/** 连着的空白（含换行）合成一个空格 */
function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, " ").trim();
}

/** 表格格子里没转义的 |（前面是偶数个反斜杠）都转义，不然会被当成格子的分隔 */
function escapePipes(text: string): string {
  return text.replace(/(?<=(?:^|[^\\])(?:\\\\)*)\|/g, "\\|");
}

/**
 * 模型的结果按选区所在的块规整（差异里显示的、写进去的都是规整后的）：最外层的正文原样（有空行就是几段）；
 * 标题、列表和引用这些容器里的段落合成一行（Marko 原样拼进原文：标题有了换行就断开，容器里有了空行，后面的就跑出列表、引用）；
 * 表格的格子也合成一行，再转义 |
 */
export function fitResult(text: string, block: BlockKind): string {
  switch (block) {
    case "paragraphs":
      return text;
    case "heading":
    case "nested":
      return oneLine(text);
    case "cell":
      return escapePipes(oneLine(text));
  }
}

/** 「应用」前核对选区前后各多少字和当时一样 */
const NEAR_CHARS = 200;

/**
 * 把选区换成 text（A-7 的「应用」；没有选中时是在光标处插入；text 已经按块规整过）：先核对那一段、它前后各 200 字、
 * 所在的块都还是原来的，期间正文改过就不换，返回 false（没选中文字时只核对选区不够：前面改过的话位置已经挪了；
 * 段落改成了列表项时文字不变，规整的办法却变了）。换的时候进编辑器的撤销历史，正文变成未保存；换完光标在结果后面，滚到看得见。
 */
export function replaceSelection(editor: Editor, selection: EditorSelection, text: string): boolean {
  const { doc } = editor.state;
  const size = doc.content.size;
  if (selection.to > size || selection.from > selection.to) {
    return false;
  }
  const before = selection.before.slice(-NEAR_CHARS);
  const after = selection.after.slice(0, NEAR_CHARS);
  if (
    textBetween(doc, selection.from, selection.to) !== selection.text ||
    !textBetween(doc, 0, selection.from).endsWith(before) ||
    !textBetween(doc, selection.to, size).startsWith(after) ||
    blockOf(doc, selection.from, selection.to) !== selection.block
  ) {
    return false;
  }
  // Marko 的命令按编辑器当前的选区换：先把选区放回去（各自一次事务，Marko 的命令不跟 Tiptap 的链式命令共用事务）
  editor.commands.setTextSelection({ from: selection.from, to: selection.to });
  if (!(editor.commands as unknown as MarkoCommands).insertText(text)) {
    return false;
  }
  editor.chain().focus().scrollIntoView().run();
  return true;
}
