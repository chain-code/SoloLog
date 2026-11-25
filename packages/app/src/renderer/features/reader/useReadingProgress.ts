import { useElementSize, useScroll } from "@vueuse/core";
import { computed, type ComputedRef, type Ref } from "vue";

/**
 * R-4 阅读进度：正文区滚到了第几（百分比）。正文区是自己滚的容器；滚动位置、容器高度、
 * 内容高度（Marko 渲染出来会变高）都由 VueUse 跟踪。内容不满一屏、没得滚时为 null，不显示进度条。
 */
export function useReadingProgress(scroller: Ref<HTMLElement | null>): ComputedRef<number | null> {
  const { y } = useScroll(scroller);
  const { height: viewport } = useElementSize(scroller);
  // 内容的高度要算上它的内边距（border-box），和正文区能滚的范围对得上
  const { height: content } = useElementSize(() => (scroller.value?.firstElementChild as HTMLElement | null) ?? null, undefined, {
    box: "border-box",
  });

  return computed(() => {
    const element = scroller.value;
    if (!element) {
      return null;
    }
    const max = content.value - viewport.value;
    if (max <= 1) {
      return null;
    }
    return Math.min(100, Math.max(0, Math.round((y.value / max) * 100)));
  });
}
