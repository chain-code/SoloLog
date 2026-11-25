import type { Logger } from "@sololog/core";
import { createIPCHandler, type IPCHandler } from "electron-trpc/main";
import { type AppRouter, isUnexpected, type RouterContext } from "./router.ts";

export interface IpcOptions {
  router: AppRouter;
  context: RouterContext;
  isTrusted(senderUrl: string | undefined): boolean;
  logger: Logger;
}

/**
 * 把命令挂到 IPC 上（docs/architecture.md 4.1 节）：electron-trpc 负责收发，这里只给它发送方校验、上下文和出错日志。
 * 预加载由我们自己的脚本暴露（preload: false），因为 electron-trpc 被打进了主进程的包里。
 */
export function registerIpc(options: IpcOptions): IPCHandler {
  return createIPCHandler({
    router: options.router,
    preload: false,
    allow: (event) => {
      // 只认窗口顶层的入口页：子框架、内容资源都不行（docs/architecture.md 4.1、第 9 节）
      const frame = event.senderFrame;
      const url = frame?.url;
      if (frame && frame.parent === null && options.isTrusted(url)) {
        return true;
      }
      options.logger.warn(`拒绝来源不明的请求（${url ?? "没有来源"}）`);
      return false;
    },
    createContext: () => options.context,
    onError: ({ error, path }) => {
      if (isUnexpected(error)) {
        options.logger.error(`命令 ${path} 出错`, error.cause ?? error);
      }
    },
  });
}
