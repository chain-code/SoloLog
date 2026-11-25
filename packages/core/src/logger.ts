/** core 用的日志接口；应用的主进程传入写文件的实现（D-5）。 */
export interface Logger {
  info(message: string): void;
  warn(message: string, error?: unknown): void;
  error(message: string, error?: unknown): void;
}

export const consoleLogger: Logger = {
  info: (message) => console.info(message),
  warn: (message, error) => console.warn(message, error ?? ""),
  error: (message, error) => console.error(message, error ?? ""),
};

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
