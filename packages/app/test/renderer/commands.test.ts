import { afterEach, describe, expect, it, vi } from "vitest";
import { availability, ignoredFor, keyLabel, keysOf, registerCommand, runCommand } from "../../src/renderer/shell/commands.ts";

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) {
    disposers.pop()?.();
  }
});

describe("S-5、U-2 命令登记", () => {
  it("U-2 按钮和快捷键执行同一个命令；不可用时不执行，给出原因", () => {
    let busy = false;
    const run = vi.fn();
    disposers.push(registerCommand({ id: "test.reload", title: "重新加载", when: () => (busy ? "正在重新加载" : true), run }));

    expect(availability("test.reload")).toBe(true);
    expect(runCommand("test.reload")).toBe(true);
    busy = true;
    expect(availability("test.reload")).toBe("正在重新加载");
    expect(runCommand("test.reload")).toBe(false);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("没登记的命令不可用；注销后也不可用", () => {
    expect(availability("test.missing")).toBe("暂不可用");
    expect(runCommand("test.missing")).toBe(false);
    const dispose = registerCommand({ id: "test.once", title: "一次", run: () => undefined });
    expect(availability("test.once")).toBe(true);
    dispose();
    expect(availability("test.once")).toBe("暂不可用");
  });
});

describe("U-6 快捷键", () => {
  /** 测试里没有 DOM：拿一个假的元素顶上，editable 是不是输入框，inEditor 是不是在正文编辑器（contenteditable）里 */
  class FakeElement {
    readonly editable: boolean;
    readonly inEditor: boolean;
    constructor(editable: boolean, inEditor: boolean) {
      this.editable = editable;
      this.inEditor = inEditor;
    }
    matches(selector: string): boolean {
      return this.editable && (selector.includes("contenteditable") || !this.inEditor);
    }
    closest(): FakeElement | null {
      return this.inEditor ? this : null;
    }
  }
  vi.stubGlobal("Element", FakeElement);
  const press = (init: Partial<KeyboardEvent>, target = new FakeElement(false, false)) =>
    ({ repeat: false, isComposing: false, defaultPrevented: false, target, currentTarget: null, ...init }) as unknown as KeyboardEvent;

  it("U-6 按住不放的、输入法组字中的不当快捷键", () => {
    const ignore = ignoredFor(["$mod+KeyE"]);
    expect(ignore(press({ repeat: true }))).toBe(true);
    expect(ignore(press({ isComposing: true }))).toBe(true);
    expect(ignore(press({}))).toBe(false);
  });

  it("U-6 正文编辑器处理了的按键（preventDefault）以编辑器为准；别的组件处理过的照样当快捷键（目录树里 Alt+← 还是后退）", () => {
    const editor = new FakeElement(true, true);
    expect(ignoredFor(["$mod+KeyE"])(press({ defaultPrevented: true }, editor))).toBe(true);
    expect(ignoredFor(["$mod+KeyE"])(press({}, editor))).toBe(false);
    expect(ignoredFor(["$mod+KeyE"])(press({ defaultPrevented: true }, new FakeElement(true, false)))).toBe(false);
    expect(ignoredFor(["Alt+ArrowLeft"])(press({ defaultPrevented: true }))).toBe(false);
    // 输入框里 Alt+← 留给输入框；正文一直可以改，不算输入框，编辑器没处理的照样后退；正文里的 Ctrl+S 由编辑器自己处理
    expect(ignoredFor(["Alt+ArrowLeft"])(press({}, new FakeElement(true, false)))).toBe(true);
    expect(ignoredFor(["Alt+ArrowLeft"])(press({}, editor))).toBe(false);
    expect(ignoredFor(["Alt+ArrowLeft"])(press({ defaultPrevented: true }, editor))).toBe(true);
    expect(ignoredFor(["$mod+KeyS"])(press({}, editor))).toBe(true);
  });

  it("U-6 快捷键的写法：macOS 用符号，别处用 Ctrl+", () => {
    expect(keyLabel("$mod+Shift+KeyP", true)).toBe("⇧⌘P");
    expect(keyLabel("$mod+Alt+KeyI", true)).toBe("⌥⌘I");
    expect(keyLabel("$mod+Alt+KeyI", false)).toBe("Ctrl+Alt+I");
    expect(keyLabel("$mod+Shift+KeyP", false)).toBe("Ctrl+Shift+P");
    expect(keyLabel("Alt+ArrowLeft", false)).toBe("Alt+←");
    expect(keyLabel("$mod+Comma", true)).toBe("⌘,");
  });

  it("U-2 按钮的提示里写命令的快捷键：几个都写，没有的是空的", () => {
    disposers.push(registerCommand({ id: "test.forward", title: "前进", keys: ["Alt+ArrowRight", "$mod+BracketRight"], run: () => undefined }));
    disposers.push(registerCommand({ id: "test.plain", title: "没有快捷键", run: () => undefined }));
    expect(keysOf("test.forward")).toBe("Alt+→ / Ctrl+]");
    expect(keysOf("test.plain")).toBe("");
    expect(keysOf("test.missing")).toBe("");
  });
});
