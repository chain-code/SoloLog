import { api } from "../../api/index.ts";
import { resolveDocHref } from "../../shell/vaultPaths.ts";

/** 点了回答里的链接要做的：打开文章（A-3）；以前的回答里点了引用编号（打开那个出处） */
export interface AnswerLinkHandlers {
  onDoc(path: string, heading: string): void;
  onCite?(n: number): void;
}

/**
 * 回答里的链接被点（完成的回答、生成中的文字都用）：一律不让页面跟着跳（不然 `#xxx` 会改掉地址、被路由带回首页）。
 * 以前的回答里的引用编号交给 onCite；指向文章的相对链接（AI 写的路径相对 docs/，可以带 `#小节标题`，百分号编码的先解码）
 * 交给 onDoc（A-3）；网址交给系统浏览器（R-5）；别的不跟
 */
export function onAnswerLinkClick(event: MouseEvent, handlers: AnswerLinkHandlers): void {
  const link = (event.target as HTMLElement | null)?.closest("a");
  if (!link) {
    return;
  }
  event.preventDefault();
  const cite = link.dataset.cite;
  if (cite) {
    handlers.onCite?.(Number(cite));
    return;
  }
  const href = link.getAttribute("href") ?? "";
  // 按首页的位置解析：首页按 docs/ 解析，路径就是相对 docs/ 的
  const doc = resolveDocHref("", href);
  if (doc) {
    handlers.onDoc(doc.path, doc.anchor);
    return;
  }
  openWebLink(href);
}

/** 网址交给系统浏览器打开（R-5、A-4）；别的不跟 */
export function openWebLink(href: string): void {
  if (/^(https?:|mailto:)/i.test(href)) {
    void api.shell.openExternal.mutate({ url: href }).catch(() => undefined);
  }
}
