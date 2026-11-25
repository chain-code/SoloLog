/// <reference types="vite/client" />

declare global {
  interface Window {
    /** 预加载暴露的平台名（docs/architecture.md 4.1 节）；命令走 electron-trpc 的通道 */
    sololog: {
      platform: string;
    };
  }
}

export {};
