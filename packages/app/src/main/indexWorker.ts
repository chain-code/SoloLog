// 全文索引的 worker 线程（docs/architecture.md 6.2 节）：主进程用 `./indexWorker.ts?nodeWorker` 拉起，
// electron-vite 把它单独打包；建索引、搜索都在这里做，不卡主进程
import { serveIndexInWorker } from "@sololog/core";

serveIndexInWorker();
