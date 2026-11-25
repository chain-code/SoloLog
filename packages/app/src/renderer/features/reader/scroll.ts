import { headingDomId } from "../../stores/outline.ts";

/** 滚到锚点是 id 的标题（R-3、R-5、R-9）；标题还没渲染出来时返回 false */
export function scrollToHeading(id: string, smooth: boolean): boolean {
  const element = document.getElementById(headingDomId(id));
  if (!element) {
    return false;
  }
  element.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
  return true;
}

/** 正文是 Marko 异步渲染的：等标题出现再滚过去（R-9），最多等 timeoutMs */
export async function scrollToHeadingWhenReady(id: string, smooth = false, timeoutMs = 2000): Promise<boolean> {
  const start = performance.now();
  while (performance.now() - start < timeoutMs) {
    if (scrollToHeading(id, smooth)) {
      return true;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  return false;
}
