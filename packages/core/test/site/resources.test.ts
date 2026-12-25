import { expect, it } from "vitest";
import { BOOKMARK_SORT, TOOL_SORT, RESOURCE_FIELDS, RESOURCE_TABS, bookmarkOrder } from "../../src/contract/resourceFields.ts";

it("RES-01、04、05、07 阅读顺序、页签及收藏卡片排序规则两端共用", () => {
  expect(Object.values(RESOURCE_TABS)).toEqual([
    ["使用说明", "组成文件", "关联资源"], ["使用说明", "组成文件", "关联资源"],
    ["角色说明", "组成文件", "关联资源"], ["流程步骤", "组成文件", "关联资源"],
  ]);
  expect(RESOURCE_FIELDS.agents.map(item => item.key)).toEqual(["role", "instructions", "permissions", "dependencies", "example"]);
  expect(RESOURCE_FIELDS.workflows.map(item => item.key)).toEqual(["goal", "input", "steps"]);
  expect(BOOKMARK_SORT.map(item => item.title)).toEqual(["默认排序", "名称排序", "Star 数", "最近推送", "最近添加"]);
  expect(TOOL_SORT.map(item => item.title)).toEqual(["默认排序", "名称排序", "最近添加"]);
  expect(RESOURCE_FIELDS.tools.slice(0,2).map(item=>item.key)).toEqual(["url","purpose"]);
  const first = { stars: 1, pushedAt: "2026-03-01T00:00:00Z" };
  const second = { stars: 4, pushedAt: "2026-02-01T00:00:00Z" };
  expect(bookmarkOrder("saved", first, second)).toBe(0);
  expect(bookmarkOrder("stars", first, second)).toBeGreaterThan(0);
  expect(bookmarkOrder("stars", second, first)).toBeLessThan(0);
  expect(bookmarkOrder("pushedAt", first, second)).toBeLessThan(0);
});

it("RES-09 WEB-01 资源地址对保留名、符号和补充平面字符有稳定映射",async()=>{
  const {resourceRoute}=await import("../../src/contract/publicRoutes.ts");
  expect(resourceRoute("tool","C++/index","C# & 🧰")).toBe("tools/C++/_page-index/C-u23- -u26- -u1f9f0-");
  expect(resourceRoute("skill","","_INDEX")).toBe("skills/_page-_INDEX");
});
