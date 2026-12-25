import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import pLimit from "p-limit";
import { compareReadingTitles } from "../contract/resources.ts";
import type { TreeNode } from "../contract/vault.ts";
import type { Logger } from "../logger.ts";
import { stripMarkdownExtension } from "../util/text.ts";
import { asBoolean, asInteger, asText, isTrue, parseFrontMatterInner } from "./frontMatter.ts";
import { splitFile } from "./frontMatterEdit.ts";

const HEAD_BYTES = 16 * 1024;
/** 同时读的文件数：3000 篇时也不会撞上系统的打开文件数上限（X-8），交给 p-limit */
const READ_CONCURRENCY = 32;

/** 只读文件开头来取 front matter；front matter 比 16KB 长时接着读完（docs/architecture.md 3.4 节） */
async function readHead(file: string): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    const head = buffer.subarray(0, bytesRead).toString("utf8");
    if (bytesRead < HEAD_BYTES || !/^\uFEFF?---\r?\n/.test(head) || splitFile(head).inner !== null) {
      return head;
    }
  } finally {
    await handle.close();
  }
  return fs.readFile(file, "utf8");
}

function compact(node: TreeNode): TreeNode {
  return Object.fromEntries(Object.entries(node).filter(([, value]) => value !== undefined)) as TreeNode;
}

/** 排序（L-2）：目录在文章前面；再按 weight 从小到大，没写的排最后；再按标题，不分大小写 */
function compareNodes(left: TreeNode, right: TreeNode): number {
  if (left.type !== right.type) {
    return left.type === "section" ? -1 : 1;
  }
  const leftWeight = left.weight ?? Number.MAX_SAFE_INTEGER;
  const rightWeight = right.weight ?? Number.MAX_SAFE_INTEGER;
  if (leftWeight !== rightWeight) {
    return leftWeight - rightWeight;
  }
  return compareReadingTitles(left.title,right.title);
}

/** 目录要不要显示（L-5、L-6）：有内容、是特殊目录、或者有目录页 */
function isVisibleSection(section: TreeNode): boolean {
  return (section.children?.length ?? 0) > 0 || section.special === true || section.indexPath !== undefined;
}

export interface ScanOptions {
  logger?: Logger;
}

interface Scanner {
  readFields(file: string): Promise<Record<string, unknown>>;
}

async function readEntry(entry:Dirent, absoluteDir:string, relativeDir:string, scanner:Scanner): Promise<TreeNode | null> {
  const absolute = path.join(absoluteDir, entry.name);
  const relative = path.posix.join(relativeDir, entry.name);
  if (entry.isDirectory()) {
    const section = await buildSection(absolute, relative, scanner);
    return isVisibleSection(section) ? section : null;
  }
  if (!entry.isFile() || entry.name === "_index.md" || !entry.name.toLowerCase().endsWith(".md")) return null;
  const fields = await scanner.readFields(absolute);
  return compact({
    key: `article:${relative}`,
    type: "article",
    title: asText(fields.title) ?? stripMarkdownExtension(entry.name),
    path: relative,
    weight: asInteger(fields.weight),
    private: isTrue(fields.draft) || undefined,
  });
}

async function buildSection(absoluteDir: string, relativeDir: string, scanner: Scanner): Promise<TreeNode> {
  const entries = (await fs.readdir(absoluteDir, { withFileTypes: true })).filter(
    (entry) => !entry.name.startsWith("."),
  );
  const hasIndex = entries.some((entry) => entry.isFile() && entry.name === "_index.md");
  const indexFields = hasIndex ? await scanner.readFields(path.join(absoluteDir, "_index.md")) : {};

  const built = await Promise.all(entries.map(entry => readEntry(entry,absoluteDir,relativeDir,scanner)));
  const children = built.filter((node): node is TreeNode => node !== null).sort(compareNodes);
  return sectionNode(relativeDir,hasIndex,indexFields,children);
}

function sectionNode(relativeDir:string, hasIndex:boolean, indexFields:Record<string,unknown>, children:TreeNode[]):TreeNode {
  return compact({
    key: `section:${relativeDir || "root"}`,
    type: "section",
    title: asText(indexFields.title) ?? (relativeDir ? path.posix.basename(relativeDir) : "Docs"),
    path: relativeDir || undefined,
    indexPath: hasIndex && relativeDir ? path.posix.join(relativeDir, "_index.md") : undefined,
    special: asBoolean(indexFields.special) ?? false,
    weight: asInteger(indexFields.weight),
    flat: asBoolean(indexFields.bookflatsection),
    collapse: asBoolean(indexFields.bookcollapsesection),
    private: isTrue(indexFields.draft) || undefined,
    children,
  });
}

/**
 * 扫描 docs/ 生成目录树（L-1～L-6、L-13）。返回根目录下的节点。
 * 读不了的文件（被占用、没权限）不影响整棵树：当作没有字段，记一条日志。
 */
export async function buildTree(docsRoot: string, options: ScanOptions = {}): Promise<TreeNode[]> {
  const limit = pLimit(READ_CONCURRENCY);
  const scanner: Scanner = {
    readFields: (file) =>
      limit(async () => {
        try {
          return parseFrontMatterInner(splitFile(await readHead(file)).inner ?? "").fields;
        } catch (error) {
          options.logger?.warn(`读不了文章，当作没有属性：${file}`, error);
          return {};
        }
      }),
  };
  const root = await buildSection(docsRoot, "", scanner);
  return root.children ?? [];
}
