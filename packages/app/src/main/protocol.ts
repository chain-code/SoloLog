import { pathToFileURL } from "node:url";
import { AppError, type Core, type Logger } from "@sololog/core";
import { net, protocol, session } from "electron";
import { rendererFile } from "./staticFiles.ts";
import { APP_HOST, APP_ORIGIN, APP_SCHEME } from "./trust.ts";

/** 在 app ready 之前登记特权协议（docs/architecture.md 3.6 节） */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      // codeCache：界面的大文件（Marko、Mermaid、MathJax）编译一次就缓存，启动快些
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
    },
  ]);
}

function textResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function statusOf(error: unknown): number {
  if (error instanceof AppError) {
    return error.code === "not_found" || error.code === "not_configured" ? 404 : 400;
  }
  return 500;
}

/**
 * 内容资源的响应头（第 9 节）：仓库里的 SVG 当图片显示时不受影响；万一被当成页面打开，
 * 这条 CSP 不让它跑脚本、不让它联网，nosniff 不让浏览器猜类型。
 */
const VAULT_HEADERS = {
  "cache-control": "no-cache",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
  "x-content-type-options": "nosniff",
};

/** 读本机文件交给 Chromium（net.fetch 的 file://），内容类型按扩展名由它给出 */
function fetchFile(file: string): Promise<Response> {
  return net.fetch(pathToFileURL(file).toString());
}

/**
 * app:// 协议：/vault/<相对仓库根目录的路径> 是内容资源（只放行 docs/ 下的图片），其余是界面的构建产物。
 */
export function handleAppProtocol(options: { core: Core; rendererRoot: string; logger: Logger }): void {
  const { core, rendererRoot, logger } = options;

  protocol.handle(APP_SCHEME, async (request) => {
    let pathname: string;
    try {
      const url = new URL(request.url);
      if (url.host !== APP_HOST) {
        return textResponse(404, "找不到");
      }
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return textResponse(400, "地址不合规");
    }

    if (pathname.startsWith("/vault/") || pathname.startsWith("/draft/")) {
      try {
        const [, area, binding, id, ...name] = pathname.split("/");
        const asset = area === "draft"
          ? await core.workspace.image(binding, id, name.join("/"))
          : await core.vault.resolveAsset(pathname.slice("/vault/".length));
        const response = await fetchFile(asset.file);
        return new Response(response.body, { status: response.status, headers: { ...VAULT_HEADERS, "content-type": asset.contentType } });
      } catch (error) {
        const status = statusOf(error);
        if (status === 500) {
          logger.error(`读取内容资源出错：${pathname}`, error);
        }
        return textResponse(status, error instanceof Error ? error.message : "读取失败");
      }
    }

    const file = rendererFile(rendererRoot, pathname);
    if (!file) {
      return textResponse(404, "找不到");
    }
    try {
      return await fetchFile(file);
    } catch {
      return textResponse(404, "找不到");
    }
  });
}

/**
 * 开发模式：界面来自 electron-vite 的开发服务器，Marko 拼出的 /vault/… 图片请求会落到开发服务器上，
 * 这里把它们重定向到 app:// 协议（docs/architecture.md 3.6 节）。
 */
export function redirectDevVaultRequests(devUrl: string): void {
  const origin = new URL(devUrl).origin;
  session.defaultSession.webRequest.onBeforeRequest({ urls: [`${origin}/vault/*`, `${origin}/draft/*`] }, (details, callback) => {
    const { pathname, search } = new URL(details.url);
    callback({ redirectURL: `${APP_ORIGIN}${pathname}${search}` });
  });
}
