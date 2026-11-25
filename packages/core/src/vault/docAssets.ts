import { promises as fs } from "node:fs";
import path from "node:path";
import pLimit from "p-limit";
import { pathKey } from "../util/locks.ts";
import { splitFile } from "./frontMatterEdit.ts";
import { imageContentType } from "./paths.ts";
import { isIgnoredPath } from "./watcher.ts";

/** Markdown 的 ![说明](地址 "标题")、HTML 的 <img src="地址"> */
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)/g;
const HTML_IMAGE = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi;

function decoded(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

/** 找别的文章引用了哪些图片时，同时读几个文件 */
const READ_CONCURRENCY = 16;

/**
 * 正文里引用的相对图片（相对文章所在的目录，/ 分隔，已解码，可能以 ../ 开头）。网址、data:、绝对路径不算；
 * 只认 K-4 白名单里的图片类型。
 */
export function imageRefs(body: string): string[] {
  const refs = new Set<string>();
  for (const pattern of [MARKDOWN_IMAGE, HTML_IMAGE]) {
    for (const match of body.matchAll(pattern)) {
      const raw = (match[1] ?? "").replace(/^<(.*)>$/, "$1").replace(/[?#].*$/, "");
      if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("/") || raw.startsWith("\\")) {
        continue;
      }
      const normalized = path.posix.normalize(decoded(raw).replace(/\\/g, "/"));
      if (normalized === "." || normalized === ".." || !imageContentType(normalized)) {
        continue;
      }
      refs.add(normalized);
    }
  }
  return [...refs];
}

/** 正文里引用的、在文章所在目录里面（含子目录）的图片：imageRefs 里不以 ../ 开头的 */
export function localImageRefs(body: string): string[] {
  return imageRefs(body).filter((ref) => !ref.startsWith("../"));
}

/**
 * 仓库里除了 docFile 以外的文章（docs/ 下的 .md、首页）引用的图片，按各自所在的目录解析成绝对路径（pathKey）。
 * 从仓库的真实路径开始找（docFile 是真实路径；8.3 短名、链接写法的仓库路径对不上）
 */
async function imagesUsedElsewhere(vaultRoot: string, docFile: string): Promise<Set<string>> {
  const root = await fs.realpath(vaultRoot);
  const docs = path.join(root, "docs");
  const entries = await fs.readdir(docs, { recursive: true, withFileTypes: true });
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !path.relative(docs, file).split(path.sep).some(isIgnoredPath));
  files.push(path.join(root, "_index.md"));
  const self = pathKey(docFile);
  const used = new Set<string>();
  const limit = pLimit(READ_CONCURRENCY);
  await Promise.all(
    files.map((file) =>
      limit(async () => {
        if (pathKey(file) === self) {
          return;
        }
        const text = await fs.readFile(file, "utf8").catch(() => null);
        if (text === null) {
          return;
        }
        for (const ref of imageRefs(splitFile(text).body)) {
          used.add(pathKey(path.resolve(path.dirname(file), ...ref.split("/"))));
        }
      }),
    ),
  );
  return used;
}

/** 移动文章时它的图片怎么跟过去（L-9）：路径都相对文章所在的目录 */
export interface ImagesForMove {
  /** 只有这篇用的：搬过去 */
  move: string[];
  /** 别的文章也在用的：复制一份过去，原来的留着，两边都照常显示 */
  copy: string[];
}

/**
 * L-9 移动文章时跟着过去的图片：这篇文章正文引用的、在文章所在目录里面（含子目录）的图片文件（不是链接）。
 * 仓库里别的文章（含目录页、首页，按各自的相对路径解析）也引用的算共用，复制；其余的搬。
 */
export async function imagesForMove(vaultRoot: string, docFile: string, body: string): Promise<ImagesForMove> {
  const dir = path.dirname(docFile);
  const result: ImagesForMove = { move: [], copy: [] };
  const own = localImageRefs(body);
  if (own.length === 0) {
    return result;
  }
  const shared = await imagesUsedElsewhere(vaultRoot, docFile);
  for (const ref of own) {
    const file = path.join(dir, ...ref.split("/"));
    const info = await fs.lstat(file).catch(() => null);
    if (info?.isFile()) {
      (shared.has(pathKey(file)) ? result.copy : result.move).push(ref);
    }
  }
  return result;
}
