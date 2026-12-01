import type { TreeNode } from "@sololog/core/contract";

/**
 * L-4 按标题过滤的判断：titles 是这一项和它各级上层目录的标题。
 * 不分大小写；上层目录的标题匹配时，下面的全部内容都留下。
 * 「目录里有匹配的项时目录也留下」「过滤时展开」由 ElTree 的 filter 负责。
 */
export function matchesKeyword(titles: readonly string[], keyword: string): boolean {
  const normalized = keyword.trim().toLowerCase();
  return !normalized || titles.some((title) => title.toLowerCase().includes(normalized));
}

function isTarget(node: TreeNode, path: string): boolean {
  return (
    (node.type === "article" && node.path === path) ||
    (node.type === "section" && node.special === true && node.indexPath === path)
  );
}

/** 找到 match 的那个节点，返回它的各级上层目录的 key；找不到返回空的 */
function ancestorKeys(nodes: TreeNode[], match: (node: TreeNode) => boolean): string[] {
  const ancestors: string[] = [];
  const walk = (items: TreeNode[]): boolean => {
    for (const node of items) {
      if (match(node)) {
        return true;
      }
      if (node.type === "section" && node.children) {
        ancestors.push(node.key);
        if (walk(node.children)) {
          return true;
        }
        ancestors.pop();
      }
    }
    return false;
  };
  return walk(nodes) ? ancestors : [];
}

/** 文章（或特殊目录的目录页）的各级上层目录（L-1 的样式、L-3 的展开） */
export function collectAncestorKeys(nodes: TreeNode[], path: string): string[] {
  return path ? ancestorKeys(nodes, (node) => isTarget(node, path)) : [];
}

/**
 * 文章所在的各级目录的标题，从外到里（工具栏标题下面的那一行，U-2；搜索结果里的「所在目录」，S-1）。
 * 普通目录的目录页也算：是它上面的各级目录。
 */
export function ancestorTitles(nodes: TreeNode[], path: string): string[] {
  const keys = path ? ancestorKeys(nodes, (node) => isTarget(node, path) || (node.type === "section" && node.indexPath === path)) : [];
  const titles: string[] = [];
  let level = nodes;
  for (const key of keys) {
    const section = level.find((node) => node.key === key);
    if (!section) {
      break;
    }
    titles.push(section.title);
    level = section.children ?? [];
  }
  return titles;
}

/**
 * 刚载入时展开的目录（L-3）：bookFlatSection 的目录，以及当前文章的各级上层目录。
 * bookCollapseSection 的目录和博客一样收起，写了 bookFlatSection 也收起；当前文章在里面时照样展开
 */
export function collectDefaultOpenKeys(nodes: TreeNode[], activePath: string): Set<string> {
  const keys = new Set<string>();
  const walk = (items: TreeNode[]) => {
    for (const node of items) {
      if (node.type === "section") {
        if (node.flat && !node.collapse) {
          keys.add(node.key);
        }
        walk(node.children ?? []);
      }
    }
  };
  walk(nodes);
  collectAncestorKeys(nodes, activePath).forEach((key) => keys.add(key));
  return keys;
}

/** 路径对应的节点：文章，或特殊目录（按它的目录页） */
export function findNode(nodes: TreeNode[], path: string): TreeNode | undefined {
  for (const node of nodes) {
    if (isTarget(node, path)) {
      return node;
    }
    const found = node.children ? findNode(node.children, path) : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** 有没有这篇文章（或目录页）：正文里的链接打不打得开（R-5）。Windows、macOS 上打开文件不分大小写，这里也不分 */
export function hasDocument(nodes: TreeNode[], path: string): boolean {
  const wanted = path.toLowerCase();
  return nodes.some(
    (node) =>
      (node.type === "article" ? node.path : node.indexPath)?.toLowerCase() === wanted ||
      (node.children !== undefined && hasDocument(node.children, path)),
  );
}

/** 目录路径对应的目录（相对 docs/，比如 a/b） */
export function findSection(nodes: TreeNode[], sectionPath: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.type === "section" && node.path === sectionPath) {
      return node;
    }
    const found = node.children ? findSection(node.children, sectionPath) : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/** 是不是特殊目录的目录页（R-7） */
export function isSpecialIndex(nodes: TreeNode[], path: string): boolean {
  return Boolean(path) && findNode(nodes, path)?.type === "section";
}

/** L-5：没有文章的特殊目录，点它直接打开目录页 */
export function directIndexPath(node: TreeNode): string | null {
  const empty = (node.children?.length ?? 0) === 0;
  return node.type === "section" && node.special === true && empty && node.indexPath ? node.indexPath : null;
}
