import { promises as fs } from "node:fs";
import { isAppError } from "../contract/errors.ts";
import { stripBom } from "../util/text.ts";
import { resolveExistingFile } from "./paths.ts";

/** 知识库约定的正文，相对内容仓库的根目录（K-6，docs/architecture.md 2.2 节）。入口文件 CLAUDE.md、AGENTS.md 都指向它 */
export const GUIDE_FILE = ".harness/agent-protocol/working-agreement.md";

/**
 * 读知识库约定的正文（K-6）：固定路径，只读；每次现读、不缓存（AI 工具在仓库里改了约定，下一次就用上）。
 * 没有这个文件、真实位置不在仓库里（.harness 是指到外面的链接）、内容是空的，都返回 null
 */
export async function readGuide(vaultRoot: string): Promise<string | null> {
  let file: string;
  try {
    file = await resolveExistingFile(vaultRoot, GUIDE_FILE);
  } catch (error) {
    if (isAppError(error)) {
      return null;
    }
    throw error;
  }
  const text = stripBom(await fs.readFile(file, "utf8")).trim();
  return text || null;
}
