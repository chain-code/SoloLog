/**
 * core 要用、但只有装配方（应用的主进程、MCP、测试）才提供的平台能力（docs/architecture.md 1.3 节）。
 * core 里不出现 electron：应用传 Electron 的实现，测试传假的。
 */
export interface Platform {
  /** 移到系统回收站（L-10、L-11）；没有回收站的环境（MCP）不传，删除类操作不可用 */
  trash?(absolutePath: string): Promise<void>;
}

export const noPlatform: Platform = {};
