import { contextBridge } from "electron";
import { exposeElectronTRPC } from "electron-trpc/preload";

/**
 * 预加载（docs/architecture.md 4.1 节）：只暴露 electron-trpc 的收发通道和平台名，不含业务；
 * 命令的校验都在主进程。
 */
exposeElectronTRPC();
contextBridge.exposeInMainWorld("sololog", { platform: process.platform });
