import { expect, test } from "vitest";
import { dayGroup, matchesDraft } from "../../src/renderer/stores/inboxList.ts";

test("WS-03 按本地零点分组，月初能识别昨天", () => {
  const now = new Date(2026, 0, 1, 19);
  for (const [day, hour, label] of [[1, 0, "今天"], [0, 23, "昨天"], [0, 0, "昨天"], [-1, 23, "更早"]] as const) {
    expect(dayGroup(new Date(2026, 0, day, hour).getTime(), now)).toBe(label);
  }
});

test("WS-03 搜索标题、正文或来源并叠加类型", () => {
  const item = { type: "skill" as const, title: "图表", body: "SVG", source: { path: "项目/示例", version:"1" } };
  for (const text of ["", " 图表 ", "svg", "提炼", "示例"]) expect(matchesDraft(item, text, "all", "文章提炼")).toBe(true);
  expect(matchesDraft(item, "svg", "tool", "文章提炼")).toBe(false);
  expect(matchesDraft(item, "", "skill", "文章提炼")).toBe(true);
  expect(matchesDraft({ ...item, source: undefined }, "示例", "skill", "手工新建")).toBe(false);
});
