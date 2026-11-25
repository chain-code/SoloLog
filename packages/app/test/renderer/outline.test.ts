import type { OutlineItem } from "marko-editor";
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it } from "vitest";
import { useOutlineStore } from "../../src/renderer/stores/outline.ts";

beforeEach(() => {
  setActivePinia(createPinia());
});

const item = (id: string, title: string, level: number) => ({ id, title, level }) as unknown as OutlineItem;

describe("S-1 搜索结果滚到命中的小节", () => {
  it("S-1 按「小节标题、第几个」找锚点，只数一到三级标题（和切片段一样）", () => {
    const outline = useOutlineStore();
    outline.setItems([], [item("示例", "示例", 2), item("示例-1", "示例", 4), item("示例-2", "示例", 2)]);
    expect(outline.anchorOf("示例", 1)).toBe("示例");
    expect(outline.anchorOf("示例", 2)).toBe("示例-2");
    expect(outline.anchorOf("没有这个", 1)).toBeNull();
  });
});
