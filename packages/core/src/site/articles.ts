import type { PublicArticle } from "../contract/article.ts";
export type { PublicArticle } from "../contract/article.ts";
import path from "node:path";
import { ABOUT_PATH, LEGACY_BOOKMARKS_PATH } from "../contract/legacy.ts";
import { diagramsFor } from "./diagrams.ts";
import { isPublic } from "../contract/visibility.ts";
import { addressKey, type PageLinks, publicSegments } from "./routes.ts";

function checkRoute(route: string, sections: Set<string>): void {
  if ((route === "docs" || route === "") && sections.has(route)) return;
  // 旧文件名可能在 .md 前留了空格。Hugo 将末尾空格转为短横线，目录仍须严格校验。
  publicSegments(sections.has(route) ? route : route.replace(/ +$/, "-"), "docs");
  if (!sections.has(path.posix.dirname(route))) {
    throw new Error(`无效或缺少上级的公开地址：${route}`);
  }
}

// 已审阅记录仍复核旧文章的自身标记与当前公开树，私有目录不产生空壳。
export function approvedPages(pages: readonly PublicArticle[]) {
  const visible = ({ draft, state, private: own = false, inherited = false }: PublicArticle) =>
    (state === undefined || state === "archived") && !draft && isPublic({ private: own, inherited });
  const excluded = pages.filter(page => page.section && !visible(page)).map(page => page.route + "/");
  return pages.filter(page => visible(page) && !excluded.some(prefix => page.route.startsWith(prefix)));
}

const columnTag = /\{\{([<%])\s*(\/?)columns\b[^\n]*?[>%]\}\}/g;

function columnPairs(body: string): Set<number> {
  const valid = new Set<number>();
  const stack: RegExpExecArray[] = [];
  for (const tag of body.matchAll(columnTag)) {
    if (!tag[2]) {
      stack.push(tag);
      continue;
    }
    const start = stack.pop();
    if (!start || start[1] !== tag[1]) continue;
    const inner = body.slice(start.index + start[0].length, tag.index);
    if (/^\s*[-*+]\s+/.test(inner)) {
      valid.add(start.index);
      valid.add(tag.index);
    }
  }
  return valid;
}

// 错配的 columns 按原文显示。未知短代码不能交给 Hugo 执行。
function displayBody(body: string): string {
  const unknown = /\{\{[<%]\s*\/?([\w-]+)/g;
  for (const [, name] of body.matchAll(unknown)) {
    if (!["columns", "ref", "relref"].includes(name)) throw new Error(`未审核短代码：${name}`);
  }
  const valid = columnPairs(body);
  return body.replace(columnTag, (tag, _kind, _end, offset: number) => {
    // 让短代码自行解析 Markdown 列表，避免 % 记法将容器当作原始 HTML 丢弃。
    return valid.has(offset) ? "{{<" + tag.slice(3, -3) + ">}}" : "&#123;" + tag.slice(1);
  });
}

// 保持旧地址可访问。收藏页只使用当批可见的正式条目，旧正文不能绕过私有开关。
export function articleView(page: PublicArticle) {
  const file = page.route ? page.route + (page.section ? "/_index.md" : ".md") : "_index.md";
  if (file === "docs/" + ABOUT_PATH) {
    return { ...page, file, title: "关于本站", special: true, sbStandalone: "about" };
  }
  if (file === "docs/" + LEGACY_BOOKMARKS_PATH) {
    return { ...page, file, title: "开源收藏", special: true, sbStandalone: "links", body: "" };
  }
  return { ...page, file, sbStandalone: undefined };
}

/** 生成临时工程的 content/ 相对文件，不访问资料根。 */
export function articleInputs(pages: readonly PublicArticle[], links?: PageLinks): Record<string, string> {
  pages = approvedPages(pages);
  const sections = new Set(pages.filter((page) => page.section).map((page) => page.route));
  const seen = new Set<string>();
  const result: Record<string, string> = {};
  for (const page of pages) {
    checkRoute(page.route, sections);
    const key = addressKey(page.route);
    if (seen.has(key)) throw new Error(`公开地址重复：${page.route}`);
    seen.add(key);
    const { file, title, weight, special, flat, collapse, sbStandalone, body } = articleView(page);
    const front = JSON.stringify({ title, weight, special, sbStandalone, bookFlatSection: flat, bookCollapseSection: collapse,
      bookHidden:page.bookHidden, bookToc:page.bookToc, bookSearchExclude:page.bookSearchExclude,
      sbDiagrams:diagramsFor(page.route, body), ...links?.get(page.route) });
    result[file] = front + "\n\n" + displayBody(body);
  }
  return result;
}
