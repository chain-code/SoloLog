/** 正文区的滚动容器（工具栏不动，正文区自己滚）；大纲、进度条、滚到标题都按它 */
export const CONTENT_SCROLLER = ".content-scroll";

/** U-5：窗口比这个窄时，左右边栏改成浮在正文上的抽屉 */
export const NARROW_QUERY = "(max-width: 899px)";

/** U-1：左右边栏能拖的范围（px），右边栏放 AI 助手、能拖得更宽；正文区至少留这么宽 */
export const DOCK_MIN = 200;
export const SIDEBAR_MAX = 380;
export const INSPECTOR_MAX = 600;
export const CONTENT_MIN = 400;

/**
 * U-1：左右边栏实际多宽（收着的是 0）：按拖出来的宽度，窗口窄的时候让边栏变窄，正文区至少留 CONTENT_MIN。
 * 左边栏按「右边栏也开着、最窄」留地方，和拖的时候的限制一样（AppShell 里 ElSplitter 的 min 是固定的）。
 */
export function dockWidths(
  windowWidth: number,
  saved: { sidebar: number | null; inspector: number | null },
): { sidebar: number; inspector: number } {
  const fit = (width: number | null, max: number, available: number) =>
    width === null ? 0 : Math.round(Math.max(DOCK_MIN, Math.min(width, max, available)));
  const sidebar = fit(saved.sidebar, SIDEBAR_MAX, windowWidth - CONTENT_MIN - DOCK_MIN);
  return { sidebar, inspector: fit(saved.inspector, INSPECTOR_MAX, windowWidth - sidebar - CONTENT_MIN) };
}
