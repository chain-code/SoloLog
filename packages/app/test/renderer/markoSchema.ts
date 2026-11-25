import { type Node as PMNode, Schema } from "@tiptap/pm/model";

/**
 * 测试用的最小 schema：节点名、文本块、code 标记和 Marko 2.0 的一致（它的 editor/src/nodes/index.ts），
 * 只留测选区、标题 id 用得到的几种
 */
export const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    text: {},
    paragraph: { group: "block", content: "text*" },
    heading: { group: "block", content: "text*", attrs: { level: { default: 2 } } },
    blockquote: { group: "block", content: "block+" },
    bulletList: { group: "block", content: "listItem+" },
    listItem: { content: "block+" },
    codeBlock: { group: "block", content: "text*", code: true },
    table: { group: "block", content: "tableRow+" },
    tableRow: { content: "(tableCell | tableHeader)+" },
    tableCell: { content: "text*" },
    tableHeader: { content: "text*" },
  },
});

function textNodes(text: string): PMNode[] {
  return text ? [schema.text(text)] : [];
}

export const p = (text: string) => schema.node("paragraph", null, textNodes(text));
export const h = (text: string) => schema.node("heading", null, textNodes(text));
export const quote = (...children: PMNode[]) => schema.node("blockquote", null, children);
export const list = (...items: PMNode[][]) => schema.node("bulletList", null, items.map((children) => schema.node("listItem", null, children)));
export const code = (text: string) => schema.node("codeBlock", null, textNodes(text));
export const table = (...rows: string[][]) =>
  schema.node(
    "table",
    null,
    rows.map((cells) => schema.node("tableRow", null, cells.map((cell) => schema.node("tableCell", null, textNodes(cell))))),
  );
export const doc = (...children: PMNode[]) => schema.node("doc", null, children);

/** 文档里第一处 text 的位置，再往后挪 offset 个字 */
export function at(document: PMNode, text: string, offset = 0): number {
  let found = -1;
  document.descendants((node, pos) => {
    if (found >= 0) {
      return false;
    }
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (index >= 0) {
      found = pos + index + offset;
    }
    return true;
  });
  if (found < 0) {
    throw new Error(`文档里没有「${text}」`);
  }
  return found;
}
