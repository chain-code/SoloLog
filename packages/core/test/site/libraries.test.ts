import { expect, it } from "vitest";
import { LIBRARIES } from "../../src/contract/index.ts";

it("WS-07 · shell/home 同序提供六个公开栏目和形态说明，不含本机入口", () => {
  expect(LIBRARIES.map(({ key, title }) => [key, title])).toEqual([
    ["docs", "知识库"],
    ["bookmarks", "开源收藏"],
    ["tools", "工具库"],
    ["skills", "Skills"],
    ["agents", "Agents"],
    ["workflows", "工作流"],
  ]);
  for (const item of LIBRARIES) {
    expect(item.kind).toBeTruthy();
    expect(item.description).toBeTruthy();
  }
});
