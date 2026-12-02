/**
 * 文章路径和资源地址的互转（docs/architecture.md 3.6 节）。
 * 正文里的相对资源地址按文章在站内的路径 /vault/<相对仓库根目录的路径> 解析（Marko 2.0 的 host.resolveUrl 交过来），
 * 得到的站内路径由浏览器按页面的源解析，落到 app:// 协议上；链接按当前文章所在的目录解析成要打开的文章。
 * 相对地址的解析（..、.、?、#、百分号编码）都交给标准的 URL。
 */
const DOCS_PREFIX = "/vault/docs/";
const HOME_FILE = "/vault/_index.md";
/** 只借用 URL 的解析规则的假源，不会真的请求 */
const BASE = "http://vault.invalid";

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function encodePath(docPath: string): string {
  return docPath.split("/").map(encodeURIComponent).join("/");
}

/** 文章路径（相对 docs/，首页为空串）→ 文章在站内的路径；每段按 URL 规则编码 */
export function vaultFilePath(docPath: string): string {
  return docPath ? DOCS_PREFIX + encodePath(docPath) : HOME_FILE;
}

/**
 * 正文里的资源地址（Marko 2.0 的 host.resolveUrl）→ 页面里能加载的地址：相对地址按文章所在的目录解析成站内路径
 * /vault/docs/…（落到 app:// 协议上，3.6 节；协议只放行白名单里的图片，相对路径的视频、音频读不出来），和 1.x 按 filePath
 * 拼出来的一样；带协议的、站内绝对的、本文锚点原样。文件名里不是转义的 %（`100%.png`）写成 %25，协议解码时才不出错
 */
export function resolveResourceUrl(docPath: string, url: string): string {
  const target = url
    .trim()
    .replace(/\\/g, "/")
    .replace(/%(?![0-9a-f]{2})/gi, "%25");
  if (!target || target.startsWith("/") || target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return url;
  }
  try {
    const resolved = new URL(target, BASE + vaultFilePath(docPath));
    return resolved.origin === BASE ? resolved.pathname + resolved.search + resolved.hash : url;
  } catch {
    return url;
  }
}

export interface DocTarget {
  path: string;
  anchor: string;
}

/**
 * 正文里的相对链接（如 ../Go/a.md#小节）→ 要打开的文章和锚点（R-5）。
 * 按当前文章所在的目录解析（首页按 docs/ 解析）；不是 .md、跑出 docs/、绝对地址的返回 null。
 */
export function resolveDocHref(currentPath: string, href: string): DocTarget | null {
  const target = href.trim().replace(/\\/g, "/");
  if (!target || target.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(target)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(target, `${BASE}/docs/${encodePath(currentPath)}`);
  } catch {
    return null;
  }
  const pathname = safeDecode(url.pathname);
  if (!pathname.startsWith("/docs/") || !/\.md$/i.test(pathname)) {
    return null;
  }
  return { path: pathname.slice("/docs/".length), anchor: safeDecode(url.hash.slice(1)) };
}
