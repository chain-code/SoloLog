import path from "node:path";
import type { Logger } from "@sololog/core";
import log from "electron-log/main";

/** 单个日志文件的上限；超过时 electron-log 把它改名为 main.old.log（只留这一份旧的） */
const MAX_LOG_SIZE = 5 * 1024 * 1024;

/**
 * 主进程日志（D-5）：用 electron-log 写到 <数据目录>/logs/main.log，按大小轮换。
 * 另外记下主进程没接住的异常和 Electron 的崩溃类事件。只记操作和错误，不记密钥和文章正文。
 */
export function createLogger(dataDir: string, options: { echo: boolean }): Logger {
  log.transports.file.resolvePathFn = () => path.join(dataDir, "logs", "main.log");
  log.transports.file.maxSize = MAX_LOG_SIZE;
  log.transports.file.format = "{y}-{m}-{d} {h}:{i}:{s} [{level}] {text}";
  log.transports.console.level = options.echo ? "info" : false;
  log.errorHandler.startCatching({ showDialog: false });
  log.eventLogger.startLogging();

  return {
    info: (message) => log.info(message),
    warn: (message, error) => (error === undefined ? log.warn(message) : log.warn(message, error)),
    error: (message, error) => (error === undefined ? log.error(message) : log.error(message, error)),
  };
}
