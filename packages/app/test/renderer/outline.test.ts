import type { OutlineItem } from "marko-editor";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { toTocItems, useOutlineStore } from "../../src/renderer/stores/outline.ts";

beforeEach(() => {
  setActivePinia(createPinia());
});

const item = (id: string, title: string, level: number) => ({ id, title, level }) as unknown as OutlineItem;

/** 按 [级别, 标题] 给出文章里的标题，得到大纲里的「第几层 标题」 */
function depths(...headings: [number, string][]): string[] {
  return toTocItems(headings.map(([level, title]) => item(title, title, level))).map((entry) => `${entry.depth} ${entry.text}`);
}

describe("R-3 大纲的层级", () => {
  it("R-3 挂在前面最近的、比它大的标题下面：中间跳过的级别不占层", () => {
    expect(depths([2, "第一章"], [4, "跳过三级"], [3, "三级"], [5, "五级"], [2, "第二章"])).toEqual([
      "1 第一章",
      "2 跳过三级",
      "2 三级",
      "3 五级",
      "1 第二章",
    ]);
  });

  it("R-3 文章里没有的级别不占层：从三级开头的三级是第 1 层；只有四到六级的三层都列得出来", () => {
    expect(depths([3, "开头"], [4, "下一层"], [1, "后面的一级"], [2, "它下面"])).toEqual([
      "1 开头",
      "2 下一层",
      "1 后面的一级",
      "2 它下面",
    ]);
    expect(depths([4, "四级"], [5, "五级"], [6, "六级"])).toEqual(["1 四级", "2 五级", "3 六级"]);
  });

  it("R-3 只有一个一级标题、而且它是第一个时是文章题目，不列；有好几个、或者不是第一个，照常列", () => {
    expect(depths([1, "题目"], [2, "第一节"], [3, "小节"])).toEqual(["1 第一节", "2 小节"]);
    expect(depths([1, "只有题目"])).toEqual([]);
    expect(depths([1, "第一章"], [2, "一节"], [1, "第二章"])).toEqual(["1 第一章", "2 一节", "1 第二章"]);
    expect(depths([2, "前言"], [1, "唯一的一级"], [2, "一节"])).toEqual(["1 前言", "1 唯一的一级", "2 一节"]);
  });

  it("R-3 最多列三层，更深的不列", () => {
    expect(depths([2, "二"], [3, "三"], [4, "四"], [5, "五"], [6, "六"], [3, "又一个三"])).toEqual([
      "1 二",
      "2 三",
      "3 四",
      "2 又一个三",
    ]);
  });
});

describe("S-1 搜索结果滚到命中的小节", () => {
  it("S-1 按「小节标题、第几个」找锚点，只数一到三级标题（和切片段一样）", () => {
    const outline = useOutlineStore();
    outline.setItems([], [item("示例", "示例", 2), item("示例-1", "示例", 4), item("示例-2", "示例", 2)]);
    expect(outline.anchorOf("示例", 1)).toBe("示例");
    expect(outline.anchorOf("示例", 2)).toBe("示例-2");
    expect(outline.anchorOf("没有这个", 1)).toBeNull();
  });
});
