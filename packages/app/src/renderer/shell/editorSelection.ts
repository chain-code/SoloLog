import type { EditorState } from "@tiptap/pm/state";

/**
 * 编辑器里选中的文字（A-4，docs/architecture.md 7.3 节）。Marko 2.0 的编辑器是 Tiptap（ProseMirror），正文组件的 editor()
 * 给出实例（ReaderView 转出来）。
 *
 * 文本块（段落、标题、表格的格子）的内容就是 Markdown 原文（行内的标记 `**`、链接……也在文字里，Marko 只是显示时藏起来），
 * 所以按文档里的文字取选区和前后文，块之间空一行。划词菜单不改正文，所以不管选区跨不跨块。
 */
export interface EditorSelection {
  text: string;
  /** 选区前后的上下文 */
  before: string;
  after: string;
}

/** 块之间：空一行（同 Markdown）；块里的叶子节点：换行 */
const BLOCK_SEPARATOR = "\n\n";
const LEAF_TEXT = "\n";

/** 选中的文字和前后各 contextChars 字；没选中、只选中空白时是 null */
export function readSelection(state: EditorState, contextChars = 1_500): EditorSelection | null {
  const { selection, doc } = state;
  const text = doc.textBetween(selection.from, selection.to, BLOCK_SEPARATOR, LEAF_TEXT);
  if (!text.trim()) {
    return null;
  }
  return {
    text,
    before: doc.textBetween(0, selection.from, BLOCK_SEPARATOR, LEAF_TEXT).slice(-contextChars),
    after: doc.textBetween(selection.to, doc.content.size, BLOCK_SEPARATOR, LEAF_TEXT).slice(0, contextChars),
  };
}
