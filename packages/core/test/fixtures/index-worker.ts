// 测试用：在 worker 线程里跑索引（和应用主进程里的 indexWorker 一样）
import { serveIndexInWorker } from "../../src/index/worker.ts";

serveIndexInWorker();
