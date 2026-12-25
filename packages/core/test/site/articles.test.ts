import { expect, it } from "vitest";
import { articleInputs } from "../../src/site/articles.ts";

const root = { route: "docs", title: "知识库", body: "", section: true };
const article = { route: "docs/demo", title: "示例", body: "## 小节\n文档", weight: 3 };

it("WEB-01 关于正文自由书写，旧收藏只保留入口，普通链接迁移后不再从原文出站", () => {
  const about = { ...root, route: "docs/about", title: "关于", body: "# 我的简介\n\n联系方式" };
  const links = { ...root, route: "docs/开源项目收藏", title: "开源项目收藏",
    body: "- ### 阅读\n  - [读物](https://reading.example.com)\n  - [项目](https://github.com/test/kit)\n- ### 工具库\n  - [工具](https://tool.example.com)" };
  const files = articleInputs([root, about, links]);
  expect(files["docs/about/_index.md"]).toContain('"sbStandalone":"about"');
  expect(files["docs/about/_index.md"].endsWith(about.body)).toBe(true);
  const projected = files["docs/开源项目收藏/_index.md"];
  expect(projected).toContain('"sbStandalone":"links"');
  expect(projected).toContain('"special":true');
  expect(projected).toContain('"title":"开源收藏"');
  expect(projected).not.toMatch(/读物|reading.example.com|github.com|tool.example.com|开源项目收藏/);
  expect(articleInputs([root, { ...about, inherited: true }, { ...links, private: true }])).toEqual(articleInputs([root]));
});

it("WEB-01 保留站点根首页正文，嵌套同名目录仍按知识库目录处理", () => {
  const home = { ...root, route: "", body: "# 我的站点" };
  const category = { ...root, route: "docs/目录" };
  const nested = { ...root, route: "docs/目录/about" };
  const files = articleInputs([home, root, category, nested]);
  expect(files["_index.md"].endsWith(home.body)).toBe(true);
  expect(files["docs/目录/about/_index.md"]).not.toContain("sbStandalone");
});

it("PUB-01 visibility 私有祖先下的文章及未归档正文不进入站点", () => {
  const section = { ...root, route: "docs/notes", private: true };
  const pages = [root, section, { ...article, route: "docs/notes/demo" }, { ...article, draft: true },
    { ...article, route: "docs/other", inherited: true }];
  expect(articleInputs(pages)).toEqual(articleInputs([root]));
});

it("WEB-01 · article 按获准路径保留原文、Book 标记和标题，排除未声明字段", () => {
  const original = { ...article, draftPath: "PRIVATE_PATH", secret: "PRIVATE_VALUE", layout: "other" };
  const files = articleInputs([root, { ...root, route: "docs/about", special: true, flat: true }, original]);
  expect(files["docs/_index.md"]).toContain("知识库");
  expect(files["docs/about/_index.md"]).toContain('"special":true');
  expect(files["docs/demo.md"]).toContain('"weight":3');
  expect(files["docs/demo.md"].endsWith(article.body)).toBe(true);
  expect(JSON.stringify(files)).not.toMatch(/PRIVATE|other/);
});
it("WEB-01 · article 拒绝越界、孤立页和相同公开地址", () => {
  for (const route of ["docs/../secret", "docs/.git", "docs/folder/missing", "/docs/a", "docs/a\\b", "docs/_index", "docs/index", "tools/run", "docs/#a", "docs/"]) {
    expect(() => articleInputs([root, { ...article, route }])).toThrow();
  }
  expect(() => articleInputs([root, article, { ...article, route: "docs/DEMO" }])).toThrow();
  expect(() => articleInputs([article])).toThrow();
  expect(() => articleInputs([{ ...root, section: false }])).toThrow();
  expect(() => articleInputs([root, { ...root, route: "docs/missing/section" }])).toThrow();
});
it("R-11 展示副本保留成对分列，未配对和非列表不会让 Hugo 解释", () => {
  const render = (body: string) => articleInputs([root, { ...article, body }])["docs/demo.md"];
  const pair = '{{% columns ratio="1:2" %}}\n- 甲\n- 乙\n{{% /columns %}}';
  // % 记法让 Goldmark 再次解析分列容器，展示副本统一用 < 记法并在容器内解析列表。
  expect(render(pair)).toContain('{{< columns ratio="1:2" >}}\n- 甲\n- 乙\n{{< /columns >}}');
  expect(render("{{% columns %}}\n- 甲\n{{< /columns >}}")).toContain("&#123;{% columns %}}\n- 甲\n&#123;{< /columns >}}");
  expect(render("{{< /columns >}}")).toContain("&#123;{< /columns >}}");
  expect(render("{{< columns >}}\n普通文字\n{{< /columns >}}")).not.toContain("{{< columns");
  expect(render("{{% columns %}}")).not.toContain("{{% columns");
  expect(() => render("{{< unsafe >}}")).toThrow(/unsafe/);
});
