import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TreeNode } from "../../src/contract/vault.ts";
import { buildTree } from "../../src/vault/tree.ts";
import { cleanupTempDirs, makeVault } from "../helpers.ts";

afterEach(cleanupTempDirs);

function titles(nodes: TreeNode[] | undefined): string[] {
  return (nodes ?? []).map((node) => node.title);
}

function find(nodes: TreeNode[], key: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.key === key) return node;
    const found = find(node.children ?? [], key);
    if (found) return found;
  }
  return undefined;
}

async function sampleTree(): Promise<TreeNode[]> {
  const vault = await makeVault({
    "docs/a-section/_index.md": "---\ntitle: 甲\nweight: 1\nbookFlatSection: true\n---\n",
    "docs/a-section/nested/_index.md": "---\ntitle: 空目录\n---\n",
    "docs/a-section/assets/x.png": "png",
    "docs/b-section/_index.md": "---\ntitle: 乙\nweight: 2\nbookCollapseSection: true\n---\n",
    "docs/b-section/z.md": "---\ntitle: Zed\nweight: 1\n---\n",
    "docs/b-section/a.md": "# 没有 front matter\n",
    "docs/b-section/c.md": "---\ntitle: c\n---\n",
    "docs/b-section/B.md": "---\ntitle: b\n---\n",
    "docs/about/_index.md": "---\ntitle: 关于\nspecial: true\n---\n",
    "docs/.hidden/secret.md": "---\ntitle: 不显示\n---\n",
    "docs/notes.txt": "不是 md",
    "docs/private.md": "---\ntitle: 私有文章\ndraft: true\n---\n",
    "docs/root-article.md": "---\ntitle: 根目录文章\nweight: 5\n---\n",
    "docs/Upper.MD": "大写扩展名",
    "docs/secret-section/_index.md": "---\ntitle: 私有目录\ndraft: true\n---\n",
  });
  return buildTree(path.join(vault, "docs"));
}

describe("目录树", () => {
  it("L-2 目录在文章前面，按 weight，再按标题不分大小写", async () => {
    const tree = await sampleTree();
    expect(titles(tree)).toEqual(["甲", "乙", "关于", "私有目录", "根目录文章", "Upper", "私有文章"]);
    expect(titles(find(tree, "section:b-section")?.children)).toEqual(["Zed", "a", "b", "c"]);
  });

  it("L-1 标题取 title，没有就用文件名或目录名；隐藏文件、非 md 文件不显示", async () => {
    const tree = await sampleTree();
    expect(find(tree, "article:b-section/a.md")?.title).toBe("a");
    expect(find(tree, "article:Upper.MD")?.title).toBe("Upper");
    expect(find(tree, "section:.hidden")).toBeUndefined();
    expect(JSON.stringify(tree)).not.toContain("notes.txt");
  });

  it("L-3 bookFlatSection 记为默认展开；节点带路径和目录页路径", async () => {
    const tree = await sampleTree();
    expect(find(tree, "section:a-section")).toMatchObject({
      path: "a-section",
      indexPath: "a-section/_index.md",
      flat: true,
      weight: 1,
    });
    expect(find(tree, "article:b-section/z.md")).toMatchObject({ path: "b-section/z.md", weight: 1 });
  });

  it("L-3 bookCollapseSection 记为默认收起", async () => {
    const tree = await sampleTree();
    expect(find(tree, "section:b-section")?.collapse).toBe(true);
    expect(find(tree, "section:a-section")?.collapse).toBeUndefined();
  });

  it("L-5 特殊目录没有文章也显示", async () => {
    const tree = await sampleTree();
    expect(find(tree, "section:about")).toMatchObject({ special: true, indexPath: "about/_index.md", children: [] });
  });

  it("L-6 有目录页的空目录显示，既没有目录页也没有文章的文件夹不显示", async () => {
    const tree = await sampleTree();
    expect(find(tree, "section:a-section/nested")).toMatchObject({ title: "空目录", children: [] });
    expect(find(tree, "section:a-section/assets")).toBeUndefined();
  });

  it("L-13 文章和目录页里 draft: true 的标为私有", async () => {
    const tree = await sampleTree();
    expect(find(tree, "article:private.md")?.private).toBe(true);
    expect(find(tree, "section:secret-section")?.private).toBe(true);
    expect(find(tree, "article:root-article.md")?.private).toBeUndefined();
  });
});
