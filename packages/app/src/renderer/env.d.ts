/// <reference types="vite/client" />

declare global {
  interface Window {
    /** 预加载暴露的平台名（docs/architecture.md 4.1 节）；命令走 electron-trpc 的通道 */
    sololog: {
      platform: string;
    };
  }

  /** Chromium 已经支持、TypeScript 的 DOM 类型还没有的选项：`nearest` 只滚最近的那一层滚动容器 */
  interface ScrollIntoViewOptions {
    container?: "all" | "nearest";
  }
}

export {};
