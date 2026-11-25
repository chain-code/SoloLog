import path from "node:path";
import { isInsideRoot } from "@sololog/core";

/** 协议请求的路径对应的界面构建产物；跑出构建目录的返回 null。内容类型由 net.fetch 按扩展名给 */
export function rendererFile(root: string, pathname: string): string | null {
  const relative = pathname.replace(/^\/+/, "") || "index.html";
  const file = path.resolve(root, ...relative.split("/"));
  return isInsideRoot(root, file) && file !== path.resolve(root) ? file : null;
}
