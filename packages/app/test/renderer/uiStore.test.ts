import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_MS, useUiStore } from "../../src/renderer/stores/ui.ts";

beforeEach(() => {
  vi.useFakeTimers();
  setActivePinia(createPinia());
});

afterEach(() => {
  vi.useRealTimers();
});

describe("U-3 消息提示", () => {
  it("U-3 成功的 4 秒后自己收起；失败的一直留着，直到关掉或换成下一条", () => {
    const ui = useUiStore();
    ui.success("已保存设置");
    vi.advanceTimersByTime(MESSAGE_MS - 1);
    expect(ui.message).toMatchObject({ tone: "success", text: "已保存设置" });
    vi.advanceTimersByTime(1);
    expect(ui.message).toBeNull();

    ui.error("上传失败");
    vi.advanceTimersByTime(MESSAGE_MS * 10);
    expect(ui.message).toMatchObject({ tone: "error", text: "上传失败" });
    ui.clearMessage();
    expect(ui.message).toBeNull();
  });

  it("U-3 只留最新的一条：前一条的计时不收掉后一条", () => {
    const ui = useUiStore();
    ui.success("第一条");
    vi.advanceTimersByTime(3000);
    ui.error("第二条失败了");
    vi.advanceTimersByTime(MESSAGE_MS);
    expect(ui.message?.text).toBe("第二条失败了");

    ui.success("第三条");
    vi.advanceTimersByTime(3000);
    ui.success("第四条");
    vi.advanceTimersByTime(3000);
    expect(ui.message?.text).toBe("第四条");
    vi.advanceTimersByTime(1000);
    expect(ui.message).toBeNull();
  });
});
