import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";

/**
 * 内容安全策略（docs/architecture.md 第 9 节）。生产模式的界面从 app://sololog 载入。
 * Marko 2.0 的图表（Mermaid 等）在它自带的沙箱页里画：blob: 地址放进 sandbox="allow-scripts" 的 iframe，图表库内联在
 * 页里的一段脚本里。blob: 页面继承这里的策略，所以放开 frame-src blob:，并且只按哈希放行沙箱页的那一段脚本
 * （不开 'unsafe-inline'）。哈希在构建时从装好的 Marko 里算（markoSandboxHashes）
 */
function productionPolicy(sandboxHashes: readonly string[]): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...sandboxHashes.map((hash) => `'${hash}'`)].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https: http:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src blob:",
  ].join("; ");
}

/** 往上找装好的 Marko 的产物目录（npm workspaces 把依赖装在仓库根目录的 node_modules） */
function markoDistDir(): string {
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", "marko-editor", "dist-lib");
    if (existsSync(candidate)) {
      return candidate;
    }
    if (path.dirname(dir) === dir) {
      throw new Error("找不到 Marko（node_modules/marko-editor）：先 npm install");
    }
  }
}

let sandboxHashes: Promise<string[]> | null = null;

/** Marko 的图表沙箱页里每一段内联脚本的 sha256（CSP 的写法）；Marko 换了画图的办法、找不到沙箱页时报错 */
function markoSandboxHashes(): Promise<string[]> {
  sandboxHashes ??= (async () => {
    const dir = markoDistDir();
    const file = readdirSync(dir).find((name) => name.startsWith("_virtual_marko-diagram-sandbox") && name.endsWith(".js"));
    if (!file) {
      throw new Error(`Marko 里没有图表沙箱页（${dir}），按 docs/architecture.md 11.4 节检查画图表的接法`);
    }
    const module = (await import(pathToFileURL(path.join(dir, file)).href)) as { default: unknown };
    if (typeof module.default !== "string") {
      throw new Error(`Marko 的图表沙箱页不是一段 HTML：${file}`);
    }
    // 浏览器按解析后的脚本文字算哈希：换行先统一成 \n（HTML 解析时会这样做）
    const scripts = [...module.default.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((match) =>
      (match[1] ?? "").replace(/\r\n?/g, "\n"),
    );
    if (scripts.length === 0) {
      throw new Error(`Marko 的图表沙箱页里没有内联脚本：${file}`);
    }
    return scripts.map((script) => `sha256-${createHash("sha256").update(script, "utf8").digest("base64")}`);
  })();
  return sandboxHashes;
}

/**
 * 开发服务器只监听本机的 IPv4 地址（X-3）。写 localhost 时 Node 在 Windows 上只监听 IPv6 的 ::1，
 * 而 Electron 连的是 127.0.0.1，会连不上。
 */
const DEV_HOST = "127.0.0.1";
const DEV_PORT = 5173;

/** 开发模式：界面来自本机的开发服务器，另放开热更新的连接和转到 app:// 的内容资源 */
function developmentPolicy(production: string): string {
  return production.replace("connect-src 'self'", `connect-src 'self' ws://${DEV_HOST}:${DEV_PORT}`).replace("img-src 'self'", "img-src 'self' app:");
}

function contentSecurityPolicy(): Plugin {
  return {
    name: "sololog-csp",
    transformIndexHtml: {
      order: "pre",
      async handler(html, context) {
        const production = productionPolicy(await markoSandboxHashes());
        const policy = context.server ? developmentPolicy(production) : production;
        return html.replace("<!-- csp -->", `<meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}

export default defineConfig({
  main: {},
  preload: {
    build: {
      // 开了沙箱的预加载脚本只能是 CommonJS
      rolldownOptions: { output: { format: "cjs" } },
    },
  },
  renderer: {
    plugins: [vue(), contentSecurityPolicy()],
    resolve: { dedupe: ["vue"] },
    server: { host: DEV_HOST, port: DEV_PORT, strictPort: true },
  },
});
