import { promises as fs } from "node:fs";
import path from "node:path";
import isPathInside from "is-path-inside";
import mime from "mime";
import { AppError } from "../contract/errors.ts";

/** K-4 的图片白名单（扩展名）；类型名由 mime 库查 */
const IMAGE_EXTENSIONS = new Set(["svg", "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

/** 扩展名（小写，不含点）；没有扩展名、或只有点开头的名字时为空串 */
export function extensionOf(relPath: string): string {
  return path.posix.extname(relPath).slice(1).toLowerCase();
}

export function imageContentType(relPath: string): string | null {
  const extension = extensionOf(relPath);
  return IMAGE_EXTENSIONS.has(extension) ? mime.getType(extension) : null;
}

/** 应用读写的文件类型（K-4）：.md 和白名单里的图片；其余为 null */
export function contentTypeOf(relPath: string): string | null {
  return isMarkdownPath(relPath) ? `${mime.getType("md")}; charset=utf-8` : imageContentType(relPath);
}

export function isMarkdownPath(relPath: string): boolean {
  return extensionOf(relPath) === "md";
}

/**
 * 整理接口里的相对路径（通用规则 4）：\ 换成 /，去掉开头的 /；
 * 有空段、.、..，或含 : 和空字符的段（Windows 的盘符、备用数据流）一律拒绝。
 */
export function normalizeRelPath(value: string, options: { allowEmpty?: boolean } = {}): string {
  const normalized = value.replace(/\\/g, "/").trim().replace(/^\/+/, "");
  if (!normalized) {
    if (options.allowEmpty) {
      return "";
    }
    throw new AppError("bad_request", "路径不能为空");
  }
  const segments = normalized.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || segment.includes(":") || segment.includes("\0")) {
      throw new AppError("bad_request", `路径不合规：${value}`);
    }
  }
  return segments.join("/");
}

/** target 是不是 root 本身或在它里面（判断交给 is-path-inside；Windows 上不分大小写） */
export function isInsideRoot(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  return path.relative(resolvedRoot, resolvedTarget) === "" || isPathInside(resolvedTarget, resolvedRoot);
}

/**
 * 在 base 下一级一级建目录 segments（已有的照用）：每一级的真实位置都在 realRoot（已求过真实路径）里才往下建，
 * 指到别处的链接不会让 realRoot 外面多出空目录（通用规则 4）。返回最后一级的真实路径；跑到外面时报 bad_request（message）。
 */
export async function ensureDirInside(realRoot: string, base: string, segments: string[], message: string): Promise<string> {
  let current = await fs.realpath(base);
  for (let index = 0; ; index += 1) {
    if (!isInsideRoot(realRoot, current)) {
      throw new AppError("bad_request", message);
    }
    const segment = segments[index];
    if (segment === undefined) {
      return current;
    }
    const next = path.join(current, segment);
    await fs.mkdir(next).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") {
        throw error;
      }
    });
    current = await fs.realpath(next);
  }
}

/**
 * 在 root 下找一个已经存在的文件（docs/architecture.md 3.1 节）：
 * 先按字面判断在不在 root 里，再求真实路径（解析符号链接）判断一次；指向目录的拒绝。
 * rel 必须已经过 normalizeRelPath。返回真实路径。
 */
export async function resolveExistingFile(root: string, rel: string): Promise<string> {
  const absolute = path.resolve(root, ...rel.split("/"));
  if (!isInsideRoot(root, absolute)) {
    throw new AppError("bad_request", `路径不在 docs 目录里：${rel}`);
  }
  let realRoot: string;
  try {
    realRoot = await fs.realpath(root);
  } catch {
    throw new AppError("not_found", `找不到目录：${root}`);
  }
  let realFile: string;
  try {
    realFile = await fs.realpath(absolute);
  } catch {
    throw new AppError("not_found", `找不到文件：${rel}`);
  }
  if (!isInsideRoot(realRoot, realFile)) {
    throw new AppError("bad_request", `路径不在 docs 目录里：${rel}`);
  }
  const stat = await fs.stat(realFile);
  if (!stat.isFile()) {
    throw new AppError("bad_request", `不是文件：${rel}`);
  }
  return realFile;
}
