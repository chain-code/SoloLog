import path from "node:path";
import { AppError } from "../contract/errors.ts";
import { imageContentType, normalizeRelPath, resolveExistingFile } from "./paths.ts";

export interface VaultAsset {
  file: string;
  contentType: string;
}

/**
 * 内容资源（R-2）：资源协议 /vault/<相对仓库根目录的路径> 交来的路径。
 * 只放行 docs/ 下白名单里的图片（K-4、docs/architecture.md 3.6 节）。
 */
export async function resolveVaultAsset(vaultRoot: string, repoRelPath: string): Promise<VaultAsset> {
  const relative = normalizeRelPath(repoRelPath);
  if (!relative.startsWith("docs/")) {
    throw new AppError("bad_request", `只能读取 docs 目录里的资源：${relative}`);
  }
  const inner = relative.slice("docs/".length);
  const contentType = imageContentType(inner);
  if (!contentType) {
    throw new AppError("bad_request", `不支持的资源类型：${inner}`);
  }
  const file = await resolveExistingFile(path.join(vaultRoot, "docs"), inner);
  return { file, contentType };
}
