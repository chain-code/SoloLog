import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { headingDomId } from "../../stores/outline.ts";
import { COLUMNS_PLUGIN_KEY, columnsPlugin } from "./columnsPlugin.ts";
import { LINK_PLUGIN_KEY, linkPlugin } from "./linkPlugin.ts";

/**
 * 装在 Marko 2.0 的编辑器（Tiptap）上的插件，补上界面要、Marko 不给的（docs/architecture.md 11.4 节）：标题的 id（这里），
 * 链接的单击（linkPlugin.ts），分列（columnsPlugin.ts）。
 *
 * 标题的 id（R-3 点大纲滚过去、随滚动高亮，R-9 带锚点打开，S-1 搜索结果滚到小节）：Marko 的标题渲染成没有 id 的
 * <h2> 这样；大纲的 id 由 Marko 按 Typora 的规则算好（outlineChange），第 n 个大纲项就是文档里的第 n 个标题节点
 * （同 Marko 自己的 jumpToAnchor：按文档顺序数，进引用、列表这些容器，不进文本块）。用节点装饰加属性，不直接改它管的
 * DOM；id 加前缀（headingDomId），免得和界面里别的元素重名。
 */
const KEY = new PluginKey<DecorationSet>("sololog-reader");

export interface ReaderPlugin {
  /** 大纲变了：按新的 id 给标题标上 */
  setHeadingIds(ids: readonly string[]): void;
  dispose(): void;
}

/** 第 n 个标题节点标上第 n 个大纲项的 id（spec 里记着原样的 id）；没有 id 的（空标题）跳过，照样算一个 */
export function headingDecorations(doc: PMNode, ids: readonly string[]): DecorationSet {
  const list: Decoration[] = [];
  let index = 0;
  doc.descendants((node, pos) => {
    if (node.type.name === "heading") {
      const id = ids[index];
      index += 1;
      if (id) {
        list.push(Decoration.node(pos, pos + node.nodeSize, { id: headingDomId(id) }, { id }));
      }
      return false;
    }
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, list);
}

/** 都放在最前面：ProseMirror 按插件的顺序问 handleClick，要在 Marko 自己的规则之前 */
export function installReaderPlugin(editor: Editor, options: { openLink(href: string): void }): ReaderPlugin {
  let ids: readonly string[] = [];
  const plugin = new Plugin<DecorationSet>({
    key: KEY,
    state: {
      init: (_config, state) => headingDecorations(state.doc, ids),
      // 文档变了、大纲变了（setHeadingIds 发的空事务）才重新标
      apply: (tr, previous) => (tr.docChanged || tr.getMeta(KEY) ? headingDecorations(tr.doc, ids) : previous),
    },
    props: {
      decorations: (state) => KEY.getState(state),
    },
  });
  for (const item of [plugin, columnsPlugin(), linkPlugin({ open: options.openLink })]) {
    editor.registerPlugin(item, (added, plugins) => [added, ...plugins]);
  }
  return {
    setHeadingIds(next) {
      if (next.length === ids.length && next.every((id, index) => id === ids[index])) {
        return;
      }
      ids = [...next];
      if (!editor.isDestroyed) {
        editor.view.dispatch(editor.state.tr.setMeta(KEY, true).setMeta("addToHistory", false));
      }
    },
    dispose() {
      if (!editor.isDestroyed) {
        editor.unregisterPlugin([KEY, COLUMNS_PLUGIN_KEY, LINK_PLUGIN_KEY]);
      }
    },
  };
}
