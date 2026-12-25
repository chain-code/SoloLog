import { isMainThread, Worker } from "node:worker_threads";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createCore, errorMessage, type IndexWorkerData, type Logger, resolveDataDir, serveIndexInWorker, WorkerIndex } from "@sololog/core";
import packageJson from "../package.json" with { type: "json" };
import { parseMcpArgs, USAGE } from "./args.ts";
import { connectedServer } from "./server.ts";
import { waitForPendingWrites } from "./tools.ts";

/**
 * SoloLog 的 MCP 服务（M-1～M-5，docs/architecture.md 第 8 节）：标准输入输出。标准输出只走协议的消息，日志写标准错误。
 * 用哪个内容仓库：--vault 给了就用它（不写进设置），没给用应用设置里的；都没有就说明原因退出。标准输入关了就退出。
 * 这个文件也当索引的 worker 线程跑（打成一个文件，不另带）：载入缓存、建索引都在 worker 里，主线程只管协议。
 */

/** 退出前最多等进行中的写入这么久 */
const EXIT_WAIT_MS = 3_000;

const logger: Logger = {
  info: (message) => process.stderr.write(`${message}\n`),
  warn: (message, error) => process.stderr.write(`注意：${message}${error ? `（${errorMessage(error, "")}）` : ""}\n`),
  error: (message, error) => process.stderr.write(`出错：${message}${error ? `（${errorMessage(error, "")}）` : ""}\n`),
};

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

async function runServer(): Promise<void> {
  let args;
  try {
    args = parseMcpArgs(process.argv.slice(2));
  } catch (error) {
    fail(`${errorMessage(error, "参数不对")}\n${USAGE}`);
  }

  const dataDir = resolveDataDir({ dev: args.dev });
  const workerData: IndexWorkerData = { dataDir, writeCache: false };
  const core = await createCore({
    dataDir,
    mode: "mcp",
    logger,
    ...(args.vault ? { vaultPath: args.vault } : {}),
    // 索引放进 worker 线程（146MB 的缓存在主线程上 JSON.parse，协议的消息要等好几秒）；MCP 不写缓存
    searchIndex: (onProgress) => new WorkerIndex(() => new Worker(new URL(import.meta.url), { workerData }), onProgress),
  });
  const vault = await core.vault.status();
  if (!vault.ok) {
    await core.close();
    fail(`用不了内容仓库：${vault.problems.join("；") || "没有设置"}。用 --vault <路径> 指定，或者先在 SoloLog 的设置里选好内容仓库。\n${USAGE}`);
  }

  const readOnly = args.readOnly;
  const token = process.env.SOLOBASE_MCP_TOKEN;
  serveStdio(() => connectedServer(core, { readOnly, token, version: packageJson.version }), {
    onerror: (error) => logger.warn("MCP 连接出错", error),
  });
  logger.info(`SoloLog MCP 已启动：内容仓库 ${vault.path}${readOnly ? "（只读）" : ""}`);
  // 先把目录树扫好（list_tree、按目录搜索、新建都要用）；扫的时候来的调用等这一次，不另扫
  void core.vault.tree().catch((error: unknown) => logger.warn("读取目录树失败", error));

  let closing = false;
  const shutdown = async () => {
    if (closing) {
      return;
    }
    closing = true;
    // MCP 关的时候没有要写的（不写缓存、不写设置），只等进行中的新建、修改写完就退出，不等监听、索引线程收尾
    await waitForPendingWrites(EXIT_WAIT_MS);
    process.exit(0);
  };
  // 客户端退出时先关标准输入（Windows 上 Claude Code 关了 300 毫秒后还在就结束进程树）
  process.stdin.once("end", () => void shutdown());
  process.stdin.once("close", () => void shutdown());
  // 信号：atomically 依赖的 when-exit 先注册了 SIGINT、SIGTERM，清掉临时文件后把同一个信号再发给自己，进程直接结束；
  // 这里的收尾不一定跑得完，MCP 关的时候没有要写的，所以无妨
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

if (isMainThread) {
  await runServer();
} else {
  serveIndexInWorker();
}
