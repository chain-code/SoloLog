import type { OutlineItem } from "marko-editor";
import { defineStore } from "pinia";
import { ref } from "vue";

export interface TocItem {
  id: string;
  text: string;
  /** 大纲里的第几层（R-3），不是标题的级别 */
  depth: 1 | 2 | 3;
}

/** R-3：大纲最多列三层 */
const MAX_DEPTH = 3;

/**
 * R-3：一个标题挂在它前面最近的、比它大的标题下面，前面没有比它大的就是第 1 层，所以文章里没有的级别不占层；
 * 只有一个一级标题、而且它是第一个标题时，它是文章题目，不列；三层以下的不列
 */
export function toTocItems(outline: OutlineItem[]): TocItem[] {
  const isTitle = outline[0]?.level === 1 && outline.filter((item) => item.level === 1).length === 1;
  /** 当前这一支从第 1 层往下各层标题的级别 */
  const branch: number[] = [];
  const items: TocItem[] = [];
  for (const item of isTitle ? outline.slice(1) : outline) {
    while ((branch.at(-1) ?? 0) >= item.level) {
      branch.pop();
    }
    branch.push(item.level);
    if (branch.length <= MAX_DEPTH) {
      items.push({ id: item.id, text: item.title, depth: branch.length as TocItem["depth"] });
    }
  }
  return items;
}

/**
 * 正文里标题元素的 id（features/reader/readerPlugin.ts 加上的）：锚点前面加前缀，免得和界面里别的元素重名
 * （标题叫「app」时会撞上挂界面的 #app）。地址里记的锚点（R-9）还是 Marko 给的原样
 */
export function headingDomId(id: string): string {
  return `heading-${id}`;
}

/** ElAnchor 用 querySelector 找标题；标题的 id 可能以数字开头、带标点，先按 CSS 规则转义 */
export function anchorHref(id: string): string {
  return `#${CSS.escape(headingDomId(id))}`;
}

function sameItems(left: TocItem[], right: TocItem[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => {
      const other = right[index];
      return other !== undefined && item.id === other.id && item.text === other.text && item.depth === other.depth;
    })
  );
}

/** 当前文章的大纲；右侧大纲栏和窄窗口的大纲抽屉共用。当前高亮哪一项由 ElAnchor 自己算 */
export const useOutlineStore = defineStore("outline", () => {
  const items = ref<TocItem[]>([]);
  /** Marko 给的全部标题（含一级），搜索结果按「小节标题、第几个」找锚点时用（S-1） */
  const all = ref<OutlineItem[]>([]);

  function setItems(next: TocItem[], raw: OutlineItem[] = []): void {
    if (!sameItems(items.value, next)) {
      items.value = next;
    }
    all.value = raw;
  }

  function clear(): void {
    items.value = [];
    all.value = [];
  }

  /** 第 headingNo 个文字是 heading 的一到三级标题的锚点（core 只按一到三级标题切片段、数第几个）；找不到返回 null */
  function anchorOf(heading: string, headingNo: number): string | null {
    const matches = all.value.filter((item) => item.level <= 3 && item.title.trim() === heading.trim());
    return matches[Math.max(0, headingNo - 1)]?.id ?? null;
  }

  return { items, all, setItems, clear, anchorOf };
});
