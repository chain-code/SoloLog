import type { TreeNode } from "@sololog/core/contract";
import { describe, expect, it } from "vitest";
import {
  ancestorTitles,
  articleChoices,
  collectAncestorKeys,
  collectDefaultOpenKeys,
  directIndexPath,
  findNode,
  findSection,
  hasDocument,
  isSpecialIndex,
  matchesKeyword,
} from "../../src/renderer/stores/treeUtils.ts";

const tree: TreeNode[] = [
  {
    key: "section:go",
    type: "section",
    title: "Go",
    path: "go",
    flat: true,
    children: [
      {
        key: "section:go/basic",
        type: "section",
        title: "基础",
        path: "go/basic",
        indexPath: "go/basic/_index.md",
        children: [{ key: "article:go/basic/a.md", type: "article", title: "Go 语言基础", path: "go/basic/a.md" }],
      },
      { key: "article:go/flag.md", type: "article", title: "flag 包", path: "go/flag.md" },
    ],
  },
  {
    key: "section:blockchain",
    type: "section",
    title: "区块链",
    path: "blockchain",
    children: [{ key: "article:blockchain/fabric.md", type: "article", title: "Fabric", path: "blockchain/fabric.md" }],
  },
  { key: "section:about", type: "section", title: "关于", path: "about", indexPath: "about/_index.md", special: true, children: [] },
];

it("WS-05 home 推荐和搜索按文库顺序取可打开的文章，保留所在目录，同名条目不会混淆", () => {
  const articles = articleChoices([
    ...tree,
    { key: "article:flag.md", type: "article", title: "flag 包", path: "flag.md" },
    { key: "bad", type: "article", title: "没有路径" },
    { key: "empty", type: "section", title: "空目录" },
  ]);
  expect(articles).toEqual([
    { path: "go/basic/a.md", title: "Go 语言基础", folder: "Go / 基础" },
    { path: "go/flag.md", title: "flag 包", folder: "Go" },
    { path: "blockchain/fabric.md", title: "Fabric", folder: "区块链" },
    { path: "flag.md", title: "flag 包", folder: "" },
  ]);
  expect(articleChoices([])).toEqual([]);
});

describe("L-4 按标题过滤（目录里有匹配项时目录留下、过滤时展开，由 ElTree 负责）", () => {
  it("L-4 不分大小写，看这一项自己的标题", () => {
    expect(matchesKeyword(["Fabric", "区块链"], "FABRIC")).toBe(true);
    expect(matchesKeyword(["flag 包", "Go"], "fabric")).toBe(false);
  });

  it("L-4 上层目录的标题匹配时，下面的全部内容都留下", () => {
    expect(matchesKeyword(["flag 包", "Go"], "go")).toBe(true);
    expect(matchesKeyword(["Go 语言基础", "基础", "Go"], "基础")).toBe(true);
  });

  it("L-4 没有关键字时全部留下", () => {
    expect(matchesKeyword(["任何标题"], "  ")).toBe(true);
  });
});

describe("S-1 所在目录", () => {
  it("S-1 文章是它上面的各级目录；普通目录的目录页是它上面的各级目录（不算它自己）", () => {
    expect(ancestorTitles(tree, "go/basic/a.md")).toEqual(["Go", "基础"]);
    expect(ancestorTitles(tree, "go/basic/_index.md")).toEqual(["Go"]);
    expect(ancestorTitles(tree, "")).toEqual([]);
  });

  it("S-5 按目录路径找目录（命令面板的「新建文章」建在当前文章所在的目录）", () => {
    expect(findSection(tree, "go/basic")?.title).toBe("基础");
    expect(findSection(tree, "go/flag.md")).toBeUndefined();
  });

  it("R-7 普通目录的目录页不算特殊目录页", () => {
    expect(isSpecialIndex(tree, "go/basic/_index.md")).toBe(false);
  });
});

describe("R-5 链接指向的文章在不在", () => {
  it("R-5 文章、目录页都算；不分大小写；目录本身、没有的不算", () => {
    expect(hasDocument(tree, "go/basic/a.md")).toBe(true);
    expect(hasDocument(tree, "Go/Basic/A.md")).toBe(true);
    expect(hasDocument(tree, "go/basic/_index.md")).toBe(true);
    expect(hasDocument(tree, "about/_index.md")).toBe(true);
    expect(hasDocument(tree, "go/basic")).toBe(false);
    expect(hasDocument(tree, "go/_index.md")).toBe(false);
    expect(hasDocument(tree, "missing.md")).toBe(false);
    expect(hasDocument([], "go/flag.md")).toBe(false);
  });
});

describe("L-3 展开与定位", () => {
  it("L-3 文章的各级上层目录", () => {
    expect(collectAncestorKeys(tree, "go/basic/a.md")).toEqual(["section:go", "section:go/basic"]);
    expect(collectAncestorKeys(tree, "about/_index.md")).toEqual([]);
    expect(collectAncestorKeys(tree, "missing.md")).toEqual([]);
    expect(collectAncestorKeys(tree, "")).toEqual([]);
  });

  it("L-3 刚载入时展开 bookFlatSection 的目录和当前文章的上层目录", () => {
    expect([...collectDefaultOpenKeys(tree, "blockchain/fabric.md")].sort()).toEqual([
      "section:blockchain",
      "section:go",
    ]);
  });

  it("L-3 bookCollapseSection 的目录刚载入时收起，写了 bookFlatSection 也收起；当前文章在里面时展开", () => {
    const sections: TreeNode[] = [
      {
        key: "section:db",
        type: "section",
        title: "数据库",
        path: "db",
        flat: true,
        collapse: true,
        children: [
          {
            key: "section:db/sql",
            type: "section",
            title: "关系型",
            path: "db/sql",
            flat: true,
            children: [{ key: "article:db/sql/mysql.md", type: "article", title: "MySQL", path: "db/sql/mysql.md" }],
          },
        ],
      },
      {
        key: "section:net",
        type: "section",
        title: "网络",
        path: "net",
        collapse: true,
        children: [{ key: "article:net/tcp.md", type: "article", title: "TCP", path: "net/tcp.md" }],
      },
    ];
    expect([...collectDefaultOpenKeys(sections, "")]).toEqual(["section:db/sql"]);
    expect([...collectDefaultOpenKeys(sections, "net/tcp.md")].sort()).toEqual(["section:db/sql", "section:net"]);
  });
});

describe("L-5、R-7 特殊目录", () => {
  it("R-7 认得特殊目录的目录页", () => {
    expect(isSpecialIndex(tree, "about/_index.md")).toBe(true);
    expect(isSpecialIndex(tree, "go/flag.md")).toBe(false);
    expect(isSpecialIndex(tree, "")).toBe(false);
    expect(findNode(tree, "go/flag.md")?.title).toBe("flag 包");
  });

  it("L-5 只有没有文章的特殊目录点了直接打开目录页", () => {
    const [go, blockchain, about] = tree;
    expect(about && directIndexPath(about)).toBe("about/_index.md");
    expect(go && directIndexPath(go)).toBeNull();
    expect(blockchain && directIndexPath(blockchain)).toBeNull();
    expect(directIndexPath({ ...about!, children: [{ key: "article:about/a.md", type: "article", title: "a", path: "about/a.md" }] })).toBeNull();
  });
});
