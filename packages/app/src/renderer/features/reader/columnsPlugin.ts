import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * 分列（R-11，docs/architecture.md 11.4 节）：成对的 columns 短代码之间的无序列表，和博客一样排成几列。只加装饰，文件内容不变。
 * 样式在 ReaderView.vue（.book-columns、.book-shortcode、.book-attr）。
 */
export const COLUMNS_PLUGIN_KEY = new PluginKey<ColumnsState>("sololog-columns");

const OPEN = /^\{\{([%<])\s*columns\b([^%>]*)[%>]\}\}$/;
const CLOSE = /^\{\{[%<]\s*\/columns\s*[%>]\}\}$/;
const RATIO = /\bratio\s*=\s*["']?([\d.]+(?::[\d.]+)*)/;
/** 标题末尾的属性（`{anchor=false}`），连同前面的空白 */
const HEADING_ATTRIBUTES = /\s*\{[^{}]*\}\s*$/;

interface Range {
  from: number;
  to: number;
}

export interface ColumnsBlock {
  open: Range;
  close: Range;
  list: Range;
  /** 列表的每一项（每一列）和它占几份 */
  items: Array<Range & { ratio: number }>;
  /** 列里标题末尾的属性 */
  attributes: Range[];
}

/** 文档最外层挨着的三块：columns 短代码的段落、无序列表、/columns 的段落 */
export function findColumns(doc: PMNode): ColumnsBlock[] {
  const blocks: ColumnsBlock[] = [];
  const children: Array<{ node: PMNode; from: number }> = [];
  doc.forEach((node, from) => children.push({ node, from }));
  for (const [index, { node, from }] of children.entries()) {
    const list = children[index + 1];
    const close = children[index + 2];
    // 每次改动都会走到这里：先看节点的种类，不是这三块的不取文字
    if (node.type.name !== "paragraph" || list?.node.type.name !== "bulletList" || close?.node.type.name !== "paragraph") {
      continue;
    }
    const open = OPEN.exec(node.textContent.trim());
    if (!open || !CLOSE.test(close.node.textContent.trim())) {
      continue;
    }
    const ratios = (RATIO.exec(open[2] ?? "")?.[1] ?? "").split(":").map(Number);
    const items: ColumnsBlock["items"] = [];
    list.node.forEach((item, offset) => {
      const start = list.from + 1 + offset;
      const ratio = ratios[items.length];
      items.push({ from: start, to: start + item.nodeSize, ratio: ratio && ratio > 0 ? ratio : 1 });
    });
    const attributes: Range[] = [];
    list.node.descendants((child, offset) => {
      const match = child.type.name === "heading" ? HEADING_ATTRIBUTES.exec(child.textContent) : null;
      if (match) {
        const start = list.from + 1 + offset + 1;
        attributes.push({ from: start + match.index, to: start + child.textContent.length });
      }
      return !child.isTextblock;
    });
    blocks.push({
      open: { from, to: from + node.nodeSize },
      close: { from: close.from, to: close.from + close.node.nodeSize },
      list: { from: list.from, to: list.from + list.node.nodeSize },
      items,
      attributes,
    });
  }
  return blocks;
}

/** 选区挨着这一段：短代码那一行、标题的属性显示出来，可以改 */
function touches(selection: Range, range: Range): boolean {
  return selection.from <= range.to && selection.to >= range.from;
}

export function columnsDecorations(doc: PMNode, selection: Range): DecorationSet {
  const decorations: Decoration[] = [];
  for (const block of findColumns(doc)) {
    for (const line of [block.open, block.close]) {
      // 段落里面（不含两头的边界）
      const active = touches(selection, { from: line.from + 1, to: line.to - 1 });
      decorations.push(Decoration.node(line.from, line.to, { class: active ? "book-shortcode active" : "book-shortcode" }));
    }
    decorations.push(Decoration.node(block.list.from, block.list.to, { class: "book-columns" }));
    for (const item of block.items) {
      decorations.push(Decoration.node(item.from, item.to, { style: `flex-grow: ${item.ratio}` }));
    }
    for (const range of block.attributes) {
      if (!touches(selection, range)) {
        decorations.push(Decoration.inline(range.from, range.to, { class: "book-attr" }));
      }
    }
  }
  return DecorationSet.create(doc, decorations);
}

interface ColumnsState {
  decorations: DecorationSet;
  /** 按住鼠标期间不换：松开之前内容跳一下，单击会变成选中一段 */
  pressed: boolean;
}

function stateOf(state: EditorState, pressed: boolean): ColumnsState {
  return { decorations: columnsDecorations(state.doc, state.selection), pressed };
}

export function columnsPlugin(): Plugin<ColumnsState> {
  return new Plugin<ColumnsState>({
    key: COLUMNS_PLUGIN_KEY,
    state: {
      init: (_config, state) => stateOf(state, false),
      apply(tr, value, _old, state) {
        const pressed = (tr.getMeta(COLUMNS_PLUGIN_KEY) as boolean | undefined) ?? value.pressed;
        const released = value.pressed && !pressed;
        if (tr.docChanged || released || (tr.selectionSet && !pressed)) {
          return stateOf(state, pressed);
        }
        return pressed === value.pressed ? value : { ...value, pressed };
      },
    },
    props: {
      decorations: (state) => COLUMNS_PLUGIN_KEY.getState(state)?.decorations,
      handleDOMEvents: {
        mousedown(view) {
          if (findColumns(view.state.doc).length === 0) {
            return false;
          }
          const mark = (pressed: boolean) => {
            if (!view.isDestroyed) {
              view.dispatch(view.state.tr.setMeta(COLUMNS_PLUGIN_KEY, pressed).setMeta("addToHistory", false));
            }
          };
          mark(true);
          // 拖放结束时没有 mouseup
          const release = new AbortController();
          for (const type of ["mouseup", "dragend", "drop"]) {
            window.addEventListener(
              type,
              () => {
                release.abort();
                mark(false);
              },
              { signal: release.signal },
            );
          }
          return false;
        },
      },
    },
  });
}
