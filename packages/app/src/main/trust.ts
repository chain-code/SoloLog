/** 界面和内容资源用的特权协议（docs/architecture.md 3.6 节） */
export const APP_SCHEME = "app";
export const APP_HOST = "sololog";
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
/** 界面的入口页 */
export const APP_ENTRY = `${APP_ORIGIN}/index.html`;

/** 入口页的路径：生产模式是 /index.html；开发服务器上也可能是 / */
const ENTRY_PATHS = new Set(["/index.html", "/"]);

/**
 * 是不是界面的入口页（docs/architecture.md 4.1、第 9 节）：只认 app://sololog/index.html；
 * 开发模式另认开发服务器上的入口页。地址后面的 #… 是界面自己的路由，不影响。
 * 内容资源（/vault/…）虽然也在 app://sololog 下，但不是入口页：它们拿不到命令，窗口也不会被导航过去。
 * 注意 Node 的 URL 不认识自定义协议的源（origin 是 "null"），所以比较协议、主机和路径。
 */
export function isTrustedUrl(url: string | undefined, devOrigin?: string): boolean {
  if (!url) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST) {
    return parsed.pathname === "/index.html";
  }
  if (devOrigin) {
    try {
      return parsed.origin === new URL(devOrigin).origin && ENTRY_PATHS.has(parsed.pathname);
    } catch {
      return false;
    }
  }
  return false;
}
