import path from "node:path";
import { parseArgs } from "node:util";

/** 命令行参数（M-1、M-4，docs/architecture.md 第 8 节） */
export interface McpArgs {
  /** --vault <路径>：用这个内容仓库（只在内存里，不写进设置）；不给就用应用设置里的。相对路径按当前目录算成绝对路径 */
  vault?: string;
  /** --read-only：只提供 noteReaders 中的工具 */
  readOnly: boolean;
  /** --dev：用开发版的数据目录（npm run mcp 带上） */
  dev: boolean;
}

export const USAGE = "用法：sololog-mcp [--vault <内容仓库的路径>] [--read-only]";

/**
 * 解析参数；不认识的参数报错（交给 node:util 的 parseArgs）。
 * --vault 给了但值是空的（比如配置里用了一个没设的变量）也报错，不悄悄换成设置里的仓库。
 */
export function parseMcpArgs(argv: readonly string[], cwd = process.cwd()): McpArgs {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      vault: { type: "string" },
      "read-only": { type: "boolean", default: false },
      dev: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  const result: McpArgs = { readOnly: values["read-only"] ?? false, dev: values.dev ?? false };
  if (values.vault !== undefined) {
    const vault = values.vault.trim();
    if (!vault) {
      throw new Error("--vault 的值是空的：要写内容仓库的路径");
    }
    result.vault = path.resolve(cwd, vault);
  }
  return result;
}
