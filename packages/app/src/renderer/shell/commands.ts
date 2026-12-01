import { tinykeys } from "tinykeys";
import { shallowReactive } from "vue";

/** true 是可用；字符串是不可用的原因（鼠标提示里显示） */
export type Availability = true | string;

/**
 * 一个操作（S-5、U-2）：顶栏按钮、菜单、快捷键、命令面板执行的都是登记在这里的同一个命令，
 * 可用条件和不可用的原因也登记在命令上。
 */
export interface Command {
  id: string;
  title: string;
  /** 快捷键（U-6），tinykeys 的写法：如 "$mod+KeyS"（Windows 是 Ctrl，macOS 是 ⌘）、"Alt+ArrowLeft" */
  keys?: string[];
  when?: () => Availability;
  run: () => unknown;
}

const registry = shallowReactive(new Map<string, Command>());

const EDITABLE = "[contenteditable], [contenteditable] *, input, select, textarea";

/**
 * 哪些按键不当快捷键（U-6）：输入法组字中的、按住不放的不算。焦点在输入框里时，
 * 带 Ctrl（macOS 上是 ⌘）的照常算（在属性的标题框里也能 Ctrl+S 保存），别的（Alt+←）留给输入框。
 * 焦点在正文编辑器（Marko）里时（正文一直可以改，不算输入框，Alt+← 照样后退）：它处理了的按键都会 preventDefault，和它冲突的（macOS 的 ⌘[ ⌘] 等）以它为准
 * （docs/architecture.md 第 10 节）；它自己处理 Ctrl+S，那里不重复。只看正文编辑器：目录树这类组件处理方向键时
 * 也会 preventDefault（不管按没按 Alt），在那里 Alt+← 照样是后退。
 */
export function ignoredFor(keys: readonly string[]): (event: KeyboardEvent) => boolean {
  const withMod = keys.every((key) => key.includes("$mod"));
  const isSave = keys.includes("$mod+KeyS");
  return (event) => {
    if (event.repeat || event.isComposing) {
      return true;
    }
    const target = event.target;
    if (!(target instanceof Element) || target === event.currentTarget || !target.matches(EDITABLE)) {
      return false;
    }
    const inBody = target.closest("[contenteditable]") !== null && !target.matches("input, select, textarea");
    if (event.defaultPrevented && inBody) {
      return true;
    }
    if (!withMod) {
      return !inBody;
    }
    return isSave && inBody;
  };
}

/** 登记命令，返回注销函数。有快捷键的由 tinykeys 绑到窗口上，哪些按键不算见 ignoredFor */
export function registerCommand(command: Command): () => void {
  registry.set(command.id, command);
  const unbind =
    typeof window !== "undefined" && command.keys?.length
      ? tinykeys(
          window,
          Object.fromEntries(
            command.keys.map((key) => [
              key,
              (event: KeyboardEvent) => {
                event.preventDefault();
                runCommand(command.id);
              },
            ]),
          ),
          { ignore: ignoredFor(command.keys) },
        )
      : undefined;
  return () => {
    unbind?.();
    if (registry.get(command.id) === command) {
      registry.delete(command.id);
    }
  };
}

export function availability(id: string): Availability {
  const command = registry.get(id);
  if (!command) {
    return "暂不可用";
  }
  return command.when ? command.when() : true;
}

export function runCommand(id: string): boolean {
  const command = registry.get(id);
  if (!command || availability(id) !== true) {
    return false;
  }
  void command.run();
  return true;
}

export function isMacPlatform(): boolean {
  return typeof window !== "undefined" && window.sololog?.platform === "darwin";
}

/** 一个命令的快捷键（U-6）的写法；没有的是空的 */
export function keysOf(id: string): string {
  return (registry.get(id)?.keys ?? []).map((key) => keyLabel(key)).join(" / ");
}

/** 全部登记的命令（命令面板用，S-5）；登记、注销时跟着变 */
export function listCommands(): Command[] {
  return [...registry.values()];
}

const KEY_NAMES: Record<string, string> = {
  Comma: ",",
  Period: ".",
  Slash: "/",
  BracketLeft: "[",
  BracketRight: "]",
  ArrowLeft: "←",
  ArrowRight: "→",
  ArrowUp: "↑",
  ArrowDown: "↓",
  Enter: "↵",
  Escape: "Esc",
};

/** 修饰键的先后：macOS 是 ⌃⌥⇧⌘（系统菜单里的写法），别处是 Ctrl、Alt、Shift；按键本身排最后 */
const MAC_ORDER = ["Control", "Alt", "Shift", "$mod"];
const OTHER_ORDER = ["$mod", "Control", "Alt", "Shift"];

/** 快捷键的写法（U-6）：tinykeys 的 "$mod+Shift+KeyP" 在 macOS 上显示成 ⇧⌘P，别处是 Ctrl+Shift+P */
export function keyLabel(key: string, mac = isMacPlatform()): string {
  const order = mac ? MAC_ORDER : OTHER_ORDER;
  const rank = (part: string) => (order.includes(part) ? order.indexOf(part) : order.length);
  const parts = key
    .split("+")
    .sort((left, right) => rank(left) - rank(right))
    .map((part) => {
      switch (part) {
        case "$mod":
          return mac ? "⌘" : "Ctrl";
        case "Shift":
          return mac ? "⇧" : "Shift";
        case "Alt":
          return mac ? "⌥" : "Alt";
        case "Control":
          return mac ? "⌃" : "Ctrl";
        default:
          if (part.startsWith("Key")) return part.slice(3);
          if (part.startsWith("Digit")) return part.slice(5);
          return KEY_NAMES[part] ?? part;
      }
    });
  return parts.join(mac ? "" : "+");
}
