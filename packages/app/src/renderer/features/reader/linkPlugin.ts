import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isMacPlatform } from "../../shell/commands.ts";
import { type InlineLink, inlineLinkAt } from "./markdownLinks.ts";

/**
 * 链接的单击（R-5，docs/architecture.md 11.4 节）：单击就打开，交给界面。装在 Marko 的编辑器的最前面，在它自己的规则
 * （Ctrl+单击打开、`#标题` 自己跳）之前拦下。不误开：拖选不算单击（ProseMirror 不报）；Shift 是扩展选区、Alt 是显示源码，
 * 交回 Marko；光标已经在这个链接里（显示着源码）时只放光标。
 */
export const LINK_PLUGIN_KEY = new PluginKey("sololog-link");

/** 打开链接的单击：左键，没按 Alt、Shift；macOS 上按着 Control 是右键菜单 */
export function isOpenClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.altKey && !event.shiftKey && !(isMacPlatform() && event.ctrlKey);
}

/** 正文里的链接元素：Marko 画的 a.md-link、`<a href>` 标签；目录（[toc]）的条目不算 */
export function linkElement(target: EventTarget | null): HTMLAnchorElement | null {
  const element = target instanceof Element ? target.closest<HTMLAnchorElement>(".ProseMirror a[href]") : null;
  return element && !element.classList.contains("md-toc-inner") ? element : null;
}

/** Marko 不交给 ProseMirror 的两种：HTML 块里的链接；图片上的链接（图片后面紧跟着的、藏起来的链接元素） */
export function blockLinkElement(target: EventTarget | null): HTMLAnchorElement | null {
  if (!(target instanceof Element)) {
    return null;
  }
  const next = target.closest(".md-image")?.nextElementSibling;
  return target.closest<HTMLAnchorElement>(".md-html-rendered a[href]") ?? (next?.matches("a.md-link[href]") ? (next as HTMLAnchorElement) : null);
}

/** 一个链接在文档里的原文：行内链接、裸网址（含尖括号里的、邮箱），其余的（引用式、`<a href>` 标签）只有位置 */
export type LinkSource =
  | { kind: "inline"; from: number; to: number; link: InlineLink; inCell: boolean }
  | { kind: "bare"; from: number; to: number; url: string }
  | { kind: "other"; pos: number };

/** block 是链接所在的文本块，offset 是链接的文字从块里第几个字开始；start 是块里第一个字在文档里的位置 */
export function sourceIn(block: PMNode, start: number, offset: number, shown: { text: string; href: string; isLink: boolean }): LinkSource {
  const text = block.textContent;
  const link = shown.isLink ? inlineLinkAt(text, offset) : null;
  if (link) {
    const inCell = block.type.name === "tableCell" || block.type.name === "tableHeader";
    return { kind: "inline", from: start + link.from, to: start + link.to, link, inCell };
  }
  const bare = [shown.text, `mailto:${shown.text}`, `http://${shown.text}`].includes(shown.href) && text.startsWith(shown.text, offset);
  return shown.isLink && bare
    ? { kind: "bare", from: start + offset, to: start + offset + shown.text.length, url: shown.text }
    : { kind: "other", pos: start + offset };
}

/** 链接元素在文档里的原文；不在文本块里（HTML 块）时是 null */
export function linkSource(view: EditorView, element: HTMLElement): LinkSource | null {
  if (element.closest(".md-html-rendered")) {
    return null;
  }
  const pos = view.state.doc.resolve(view.posAtDOM(element, 0));
  if (!pos.parent.isTextblock) {
    return null;
  }
  return sourceIn(pos.parent, pos.start(), pos.parentOffset, {
    text: element.textContent ?? "",
    href: element.getAttribute("href") ?? "",
    isLink: element.classList.contains("md-link"),
  });
}

/** 光标已经在这个链接里：行内的挨着就算（Marko 这时显示着它的源码），裸网址要在里面；其余的看旁边的标记显示着没有 */
function isEditing(view: EditorView, element: HTMLElement, selection: Selection): boolean {
  const source = linkSource(view, element);
  const at = [selection.anchor, selection.head];
  switch (source?.kind) {
    case "inline":
      return at.some((pos) => pos >= source.from && pos <= source.to);
    case "bare":
      return at.some((pos) => pos > source.from && pos < source.to);
    case "other":
      return [element.previousElementSibling, element.nextElementSibling].some((mark) => mark?.matches(".md-mark:not(.md-hidden)") === true);
    default:
      return false;
  }
}

export function linkPlugin(options: { open(href: string): void }): Plugin {
  /**
   * 按下鼠标之前的选区、有没有焦点：浏览器按下时已经把光标放进了链接，打开以后换回来，Marko 就不会把它展开成源码。
   * 正文没有焦点时（刚打开文章，光标默认在开头）不算光标在链接里，打开以后也还是没有焦点
   */
  let pressed: { doc: PMNode; selection: Selection; focused: boolean } | null = null;
  return new Plugin({
    key: LINK_PLUGIN_KEY,
    props: {
      handleDOMEvents: {
        mousedown(view) {
          pressed = { doc: view.state.doc, selection: view.state.selection, focused: view.hasFocus() };
          return false;
        },
      },
      handleClick(view, _pos, event) {
        const element = linkElement(event.target);
        if (!element || !isOpenClick(event)) {
          return false;
        }
        const before = pressed?.doc === view.state.doc ? pressed : null;
        if (before?.focused && !event.ctrlKey && !event.metaKey && isEditing(view, element, before.selection)) {
          return false;
        }
        if (before) {
          view.dispatch(view.state.tr.setSelection(before.selection).setMeta("addToHistory", false));
          if (!before.focused) {
            view.dom.blur();
          }
        }
        options.open(element.getAttribute("href") ?? "");
        return true;
      },
    },
  });
}
