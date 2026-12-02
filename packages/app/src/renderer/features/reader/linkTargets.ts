import { hasDocument, findNode } from "../../stores/treeUtils.ts";
import { headingDomId, useOutlineStore } from "../../stores/outline.ts";
import { useVaultStore } from "../../stores/vault.ts";
import { resolveDocHref, safeDecode } from "../../shell/vaultPaths.ts";

/** 正文里的一个链接指到哪（R-5） */
export type LinkTarget =
  | { kind: "heading"; id: string }
  | { kind: "doc"; path: string; anchor: string }
  | { kind: "web" | "mail"; url: string }
  | { kind: "invalid" };

/** href 是链接里原样写的地址；相对的按当前文章所在的目录解析 */
export function linkTarget(currentPath: string, href: string): LinkTarget {
  const address = href.trim();
  if (address.startsWith("#")) {
    const id = safeDecode(address.slice(1));
    return id ? { kind: "heading", id } : { kind: "invalid" };
  }
  const url = address.startsWith("//") ? `https:${address}` : address;
  if (/^https?:/i.test(url)) {
    return { kind: "web", url };
  }
  if (/^mailto:/i.test(url)) {
    return { kind: "mail", url };
  }
  const doc = resolveDocHref(currentPath, address);
  return doc ? { kind: "doc", ...doc } : { kind: "invalid" };
}

/** 判断打不打得开、写出来给人看要知道的 */
export interface LinkContext {
  hasHeading(id: string): boolean;
  hasDoc(path: string): boolean;
  headingTitle(id: string): string | undefined;
  docTitle(path: string): string | undefined;
}

/** 打不开的原因；打得开是 null */
export function linkProblem(target: LinkTarget, context: LinkContext): string | null {
  switch (target.kind) {
    case "heading":
      return context.hasHeading(target.id) ? null : "文中没有这个标题";
    case "doc":
      return context.hasDoc(target.path) ? null : `找不到这篇文章：${target.path}`;
    case "invalid":
      return "链接地址无效，无法打开";
    default:
      return null;
  }
}

/** 小窗里写的：指到哪 */
export function linkLabel(target: LinkTarget, context: LinkContext): string {
  switch (target.kind) {
    case "heading":
      return `本文：${context.headingTitle(target.id) ?? target.id}`;
    case "doc":
      return `${context.docTitle(target.path) ?? target.path}${target.anchor ? ` › ${target.anchor}` : ""}`;
    case "web":
      return safeDecode(target.url.replace(/^https?:\/\//i, "").replace(/\/$/, ""));
    case "mail":
      return safeDecode(target.url.replace(/^mailto:/i, ""));
    case "invalid":
      return "";
  }
}

export interface LinkInfo {
  target: LinkTarget;
  problem: string | null;
  label: string;
}

/** 链接指到哪、打不打得开（按现在的目录树、正文的标题）；在组件的 setup 里调用 */
export function useLinks(currentPath: () => string): (href: string) => LinkInfo {
  const vault = useVaultStore();
  const outline = useOutlineStore();
  const context: LinkContext = {
    hasHeading: (id) => document.getElementById(headingDomId(id)) !== null,
    // 目录树读不到的时候不拦：打开时自然会报原因
    hasDoc: (path) => vault.tree.length === 0 || hasDocument(vault.tree, path),
    headingTitle: (id) => outline.all.find((item) => item.id === id)?.title,
    docTitle: (path) => findNode(vault.tree, path)?.title,
  };
  return (href) => {
    const target = linkTarget(currentPath(), href);
    return { target, problem: linkProblem(target, context), label: linkLabel(target, context) };
  };
}
