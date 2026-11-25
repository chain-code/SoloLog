import type { SearchSection } from "@sololog/core/contract";
import { useNavigation } from "./navigation.ts";
import { useDocStore } from "../stores/doc.ts";
import { useOutlineStore } from "../stores/outline.ts";
import { useUiStore } from "../stores/ui.ts";

/** 等这篇文章载入、Marko 给出大纲，最多等这么久 */
const WAIT_MS = 3000;

/**
 * 打开一篇文章并滚到某个小节（S-1）。在组件的 setup 里调用（要用路由），返回打开的函数：
 * 先换文章（受通用规则 3 约束，由路由守卫问），等它载入、Marko 给出大纲以后，按「小节标题、第几个」找到那个标题的锚点，
 * 换成这个锚点（阅读视图负责滚过去）。找不到（小节在第一个标题之前、或者 Marko 没给锚点）就停在文章开头。
 */
export function useOpenAtSection() {
  const nav = useNavigation();
  const docs = useDocStore();
  const outline = useOutlineStore();
  const ui = useUiStore();

  return async function openAtSection(path: string, section?: Pick<SearchSection, "heading" | "headingNo">): Promise<void> {
    const before = nav.currentPath.value;
    await nav.openDoc(path);
    // U-5：窄窗口下打开文章后抽屉收回；点的是当前这篇时路径没变，AppShell 不会收
    ui.closeOverlay();
    if (nav.currentPath.value !== path || !section?.heading) {
      return;
    }
    const deadline = performance.now() + WAIT_MS;
    while (performance.now() < deadline) {
      const loaded = docs.doc?.path === path && !docs.loading;
      const anchor = loaded ? outline.anchorOf(section.heading, section.headingNo) : null;
      if (anchor) {
        nav.setAnchor(anchor);
        return;
      }
      // 同一篇里跳小节时大纲已经在了，找不到就是没有这个锚点
      if (loaded && before === path && outline.all.length > 0) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
}
