import { expect, test } from "vitest";
import { bookmarkOrder, resourceCard, TOOL_SORT } from "../../src/contract/resourceFields.ts";

test("RES-07 bookmarks 仓库展示来源与紧凑 Star 值，网页按实际类型展示，不虚构仓库指标", () => {
  const repo = { type: "bookmark", title: "库", url: "https://github.com/test/demo", repository: true } as const;
  expect(resourceCard(repo)).toMatchObject({ kind:"GitHub 仓库", source:"test/demo", stars:"", foot:"" });
  expect(resourceCard({ ...repo, stars:0 }).stars).toBe("0");
  expect(resourceCard({ ...repo, stars:999 }).stars).toBe("999");
  expect(resourceCard({ ...repo, stars:1000 }).stars).toBe("1k");
  expect(resourceCard({ ...repo, stars:1378 }).stars).toBe("1.4k");
  for (const [url, title, kind, source] of [
    ["https://docs.example.com/a.PDF?q=1", "文章", "PDF 图书", "docs.example.com"],
    ["https://www.youtube.com/watch?v=a", "视频介绍", "视频", "youtube.com"],
    ["https://code.example.com/book/one", "入门", "在线图书", "code.example.com"],
    ["https://example.com", "教程", "教程", "example.com"],
    ["https://example.com/docs/", "例子", "文档", "example.com"],
    ["https://blog.example.com", "随笔", "博客", "blog.example.com"],
    ["https://www.example.com", "资讯", "网站", "example.com"],
  ] as const) {
    expect(resourceCard({ type:"bookmark", title, url, stars:9000 })).toMatchObject({ kind, source, stars:"" });
  }
});

test("RES-01 tool 两类工具各有来源，GitHub 软件项目仍为工具", () => {
  const tool = { type:"tool", title:"画图" } as const;
  expect(resourceCard({ ...tool, url:"https://www.example.com/" })).toMatchObject({ kind:"网址工具", source:"example.com", foot:"网站" });
  expect(resourceCard({ ...tool, url:"https://github.com/user/tool/releases" })).toMatchObject({ kind:"软件项目", source:"user/tool", foot:"GitHub" });
  expect(resourceCard({ ...tool, platform:"Windows" })).toMatchObject({ kind:"本地文件", source:"Windows", foot:"文件" });
  expect(resourceCard(tool).source).toBe("");
});

test("RES-07 RES-01 bookmarks tool 两端按标题、时间和仓库快照排序，未知值置后", () => {
  const a = { title:"alpha", added:1000, stars:1, pushedAt:"2020" };
  const b = { title:"beta", added:1200, stars:2, pushedAt:"2022" };
  expect(TOOL_SORT.map(s => s.key)).toEqual(["saved", "name", "recent"]);
  expect(bookmarkOrder("name",{},{})).toBe(0);
  expect(bookmarkOrder("stars",{stars:0},{})).toBeLessThan(0);
  expect(bookmarkOrder("name",a,b)).toBeLessThan(0);
  expect(bookmarkOrder("recent",a,b)).toBeGreaterThan(0);
  for (const key of ["stars","pushedAt","recent"]) {
    expect(bookmarkOrder(key,a,b)).toBeGreaterThan(0);
    expect(bookmarkOrder(key,a,{})).toBeLessThan(0);
    expect(bookmarkOrder(key,{},a)).toBeGreaterThan(0);
    expect(bookmarkOrder(key,{},{})).toBe(0);
  }
  expect(bookmarkOrder("saved",a,b)).toBe(0);
});

test("RES-07 RES-01 卡片按标题选择图标，仍保留原资源类型与外链", () => {
  const url = "https://github.com/demo/example";
  for (const [title, icon] of [
    ["视频下载", "Video"], ["数据库", "Boxes"], ["教材", "BookOpen"],
    ["PDF 转换", "FileText"], ["格式化 JSON", "Code"], ["图库", "Layers"],
  ] as const) {
    expect(resourceCard({title, type:"tool", url})).toMatchObject({icon, kind:"软件项目"});
  }
  expect(resourceCard({ title:"视频下载", type:"bookmark", url, repository:true }).icon).toBe("Video");
  expect(resourceCard({ title:"下载视频", type:"bookmark", url:"https://example.org/video.pdf" }).icon).toBe("FileText");
});
