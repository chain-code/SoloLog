import { describe, expect, it } from "vitest";
import { CONTENT_MIN, DOCK_MIN, dockWidths, INSPECTOR_MAX, SIDEBAR_MAX } from "../../src/renderer/shell/layout.ts";

describe("U-1 左右边栏的宽度", () => {
  it("窗口够宽时就是拖出来的宽度；超出能拖的范围的收到两头（左边栏最宽 380，右边栏 600）；收着的是 0", () => {
    expect([SIDEBAR_MAX, INSPECTOR_MAX]).toEqual([380, 600]);
    expect(dockWidths(1440, { sidebar: 260, inspector: 280 })).toEqual({ sidebar: 260, inspector: 280 });
    expect(dockWidths(1440, { sidebar: 260, inspector: 560 })).toEqual({ sidebar: 260, inspector: 560 });
    expect(dockWidths(1440, { sidebar: 50, inspector: 900 })).toEqual({ sidebar: DOCK_MIN, inspector: INSPECTOR_MAX });
    expect(dockWidths(1440, { sidebar: 900, inspector: 50 })).toEqual({ sidebar: SIDEBAR_MAX, inspector: DOCK_MIN });
    expect(dockWidths(1440, { sidebar: null, inspector: 280 })).toEqual({ sidebar: 0, inspector: 280 });
    expect(dockWidths(1440, { sidebar: 260, inspector: null })).toEqual({ sidebar: 260, inspector: 0 });
  });

  it("窗口窄的时候边栏变窄，正文区至少留 400，哪边都不窄过 200", () => {
    for (let width = 900; width <= 1300; width += 10) {
      for (const saved of [
        { sidebar: 380, inspector: 380 },
        { sidebar: 260, inspector: 280 },
        { sidebar: 200, inspector: 380 },
        { sidebar: 380, inspector: 600 },
      ]) {
        const { sidebar, inspector } = dockWidths(width, saved);
        expect(width - sidebar - inspector, `${width} ${JSON.stringify(saved)}`).toBeGreaterThanOrEqual(CONTENT_MIN);
        expect(Math.min(sidebar, inspector)).toBeGreaterThanOrEqual(DOCK_MIN);
        expect(sidebar).toBeLessThanOrEqual(saved.sidebar);
        expect(inspector).toBeLessThanOrEqual(saved.inspector);
      }
    }
    expect(dockWidths(900, { sidebar: 380, inspector: 380 })).toEqual({ sidebar: 300, inspector: 200 });
    expect(dockWidths(1300, { sidebar: 380, inspector: 600 })).toEqual({ sidebar: 380, inspector: 520 });
  });
});
