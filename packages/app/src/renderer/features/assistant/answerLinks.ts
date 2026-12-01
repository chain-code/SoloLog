import { api } from "../../api/index.ts";

/**
 * 回答里的链接被点（完成的回答、生成中的文字都用）：一律不让页面跟着跳（不然 `#xxx` 会改掉地址、被路由带回首页）；
 * 引用编号交给 onCite（打开出处，A-3）；网址交给系统浏览器（R-5）；别的不跟
 */
export function onAnswerLinkClick(event: MouseEvent, onCite?: (n: number) => void): void {
  const link = (event.target as HTMLElement | null)?.closest("a");
  if (!link) {
    return;
  }
  event.preventDefault();
  const cite = link.dataset.cite;
  if (cite) {
    onCite?.(Number(cite));
    return;
  }
  openWebLink(link.getAttribute("href") ?? "");
}

/** 网址交给系统浏览器打开（R-5、A-4）；别的不跟 */
export function openWebLink(href: string): void {
  if (/^(https?:|mailto:)/i.test(href)) {
    void api.shell.openExternal.mutate({ url: href }).catch(() => undefined);
  }
}
