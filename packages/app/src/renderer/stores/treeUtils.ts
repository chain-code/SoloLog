import { compareReadingTitles, isStandalonePage, type ResourceFolder, type SkillSummary, type TreeNode } from "@sololog/core/contract";

/** 仅移出独立页，历史目录如有其他文章仍可正常浏览。 */
export function libraryNodes(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap(node => {
    const { indexPath = "" } = node;
    if (!isStandalonePage(indexPath)) return [node];
    return node.children?.length ? [{ ...node, special: false, indexPath: undefined }] : [];
  });
}

/** PUB-01：目录本身的私有开关不算作祖先限制。 */
export function privateParent(nodes: TreeNode[], path: string): boolean {
  return nodes.some(node => node.type === "section" && !!node.path && path.startsWith(node.path + "/")
    && (node.private || privateParent(node.children ?? [], path)));
}

/** 只列这次解除私有或移动后新允许发布的文件。 */
export function exposedItems(nodes: TreeNode[], node: TreeNode, moveTo?: string): string[] {
  const inherited = privateParent(nodes, node.path ?? "");
  if (moveTo === undefined ? inherited || !node.private : !inherited || node.private || privateParent(nodes, moveTo + "/")) return [];
  return unrestrictedFiles(node);
}

function unrestrictedFiles(node: TreeNode): string[] {
  const paths: string[] = [];
  function visit(item: TreeNode): void {
    const path = item.type === "article" ? item.path : item.indexPath;
    if (path) paths.push(path);
    item.children?.filter(child => !child.private).forEach(visit);
  }
  visit(node);
  return paths;
}

export function folders(nodes: TreeNode[], prefix = ""): { path: string; label: string }[] {
  return nodes.flatMap(node => {
    if (node.type !== "section" || !node.path) return [];
    const label = prefix + node.title;
    return [{ path: node.path, label }, ...folders(node.children ?? [], label + " / ")];
  });
}

export interface SkillNode {
  title: string;
  id: string;
  children?: SkillNode[];
  private?: boolean;
}

/** 从库标题打开深层目录时，收起的祖先也要展开。 */
export function folderPaths(folder: string): string[] {
  const parts = folder.split("/");
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

export function skillTree(skills: SkillSummary[], directories: ResourceFolder[] = []): SkillNode[] {
  const root: SkillNode[] = [];
  const groups = new Map<string, SkillNode[]>();
  const restricted = new Set(directories.filter(row => row.private).map(row => "/" + row.folder));
  for (const item of [...directories, ...skills]) {
    let path = "";
    let level = root;
    for (const title of item.folder.split("/").filter(Boolean)) {
      path += "/" + title;
      let children = groups.get(path);
      if (!children) {
        children = [];
        groups.set(path, children);
        const group: SkillNode = { id:path, title, children };
        if (restricted.has(path)) group.private = true;
        level.push(group);
      }
      level = children;
    }
    if ("id" in item) level.push({ title: item.title, id: item.id, private: item.private || item.inherited });
  }
  for (const level of [root,...groups.values()]) {
    level.sort((a,b)=> Number(!!b.children) - Number(!!a.children) || compareReadingTitles(a.title,b.title));
  }
  return root;
}

export function resourceBranch(tree: SkillNode[], folder:string) {
  let nodes = tree;
  for (const name of folder.split("/").filter(Boolean)) {
    const children = nodes.find(node=>node.children && node.title === name)?.children;
    if (!children) return [];
    nodes = children;
  }
  return nodes;
}

/** 复用侧栏的层级顺序，包括未放入条目的目录。 */
export function resourceChoices(tree: SkillNode[]): { path: string; label: string }[] {
  return tree.flatMap(node => {
    if (!node.children) return [];
    const path = node.id.slice(1);
    return [{ path, label: path.replaceAll("/", " / ") }, ...resourceChoices(node.children)];
  });
}

/** 首页推荐、进入库和删除后的默认选择均取目录中首个可读叶节点。 */
export function firstResource<T extends SkillSummary>(items:T[]):T | undefined {
  let node = skillTree(items.filter(item => item.version))[0];
  while (node?.children) node = node.children[0];
  return items.find(item => item.id === node?.id);
}

/** WS-05：推荐和全局搜索按目录树顺序列可打开的文章，保留同名文章各自的路径。 */
export function articleChoices(nodes: TreeNode[]) {
  const articles: { title: string; path: string; folder: string }[] = [];
  function visit(items: TreeNode[] = [], parents: string[]): void {
    for (const node of items) {
      if (node.type === "section") {
        visit(node.children, [...parents, node.title]);
      } else if (node.path) {
        articles.push({ title: node.title, path: node.path, folder: parents.join(" / ") });
      }
    }
  }
  visit(nodes, []);
  return articles;
}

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
