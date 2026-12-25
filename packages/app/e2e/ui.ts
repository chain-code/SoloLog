import { type ElectronApplication, expect, type Page, type Locator } from "@playwright/test";

/** 正则：整段文字就是 text（两头可以有空白） */
export function exact(text: string): RegExp {
  return new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
}

/** 左边栏目录树（ElTree）里标题是 title 的那一行 */
export function treeItem(window: Page, title: string) {
  return window
    .locator(".sidebar-dock .el-tree-node__content")
    .filter({ has: window.locator(".tree-label", { hasText: exact(title) }) });
}

/** 文章标题：页脚里的（R-8） */
export function articleTitle(window: Page) {
  return window.locator(".doc-footer .footer-title");
}

/** 工具栏上的保存状态（E-3）：平时没有；保存中…、已保存、保存失败、有冲突 */
export function saveStatus(window: Page) {
  return window.locator(".toolbar .save-status");
}

/** 点主导航的「设置」（WS-02），返回设置窗口 */
export async function openSettings(window: Page) {
  await window.locator(".sb-nav").getByRole("button", { name: "设置", exact: true }).click();
  const dialog = window.getByRole("dialog", { name: "设置" });
  await dialog.waitFor();
  return dialog;
}

/** 命令面板的输入框（S-5） */
export function paletteInput(window: Page) {
  return window.getByRole("textbox", { name: "命令面板" });
}

/** 只重读知识库，避免误用全库重读命令。 */
export async function reloadLibrary(window: Page) {
  await window.keyboard.press(process.platform === "darwin" ? "Meta+Shift+P" : "Control+Shift+P");
  await paletteInput(window).fill("重新加载知识库");
  await paletteInput(window).press("Enter");
}

/** 把窗口的内容区改成这么大 */
export async function resizeWindow(app: ElectronApplication, window: Page, width: number, height: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const [win] = BrowserWindow.getAllWindows();
      win?.unmaximize();
      win?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(() => window.evaluate(() => globalThis.innerWidth)).toBe(width);
}

/** 正文里显示的文字就是 text 的链接（R-5） */
export function bodyLink(window: Page, text: string) {
  return window.locator(".reader .ProseMirror a[href]").filter({ hasText: exact(text) });
}

/**
 * 在正文（Marko 2.0 的 Tiptap 编辑器）里改选区：select 选中这段文字，cursor 把光标放到它后面，prepend 在正文开头插一段字
 * （用 Marko 自己的 insertText 命令，同打字）。编辑器实例是 Tiptap 挂在编辑区元素上的（.ProseMirror 的 editor 属性）
 */
export async function editBody(window: Page, kind: "select" | "cursor" | "prepend", text: string): Promise<void> {
  await window.locator(".reader .ProseMirror").first().waitFor();
  await window.evaluate(
    ({ kind: action, text: target }) => {
      interface TextNode {
        isText: boolean;
        text?: string;
      }
      interface TiptapLike {
        state: { doc: { descendants(visit: (node: TextNode, pos: number) => boolean | void): void } };
        view: { focus(): void };
        commands: {
          setTextSelection(position: number | { from: number; to: number }): boolean;
          insertText(value: string): boolean;
        };
      }
      const dom = document.querySelector(".reader .ProseMirror") as (HTMLElement & { editor?: TiptapLike }) | null;
      const editor = dom?.editor;
      if (!editor) {
        throw new Error("找不到正文的编辑器");
      }
      if (action === "prepend") {
        editor.commands.setTextSelection(1);
        editor.commands.insertText(target);
        return;
      }
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from >= 0) {
          return false;
        }
        const at = node.isText ? (node.text ?? "").indexOf(target) : -1;
        if (at >= 0) {
          from = pos + at;
        }
        return true;
      });
      if (from < 0) {
        throw new Error(`正文里没有「${target}」`);
      }
      const end = from + target.length;
      editor.commands.setTextSelection(action === "select" ? { from, to: end } : { from: end, to: end });
      editor.view.focus();
    },
    { kind, text },
  );
}

/** 在正文里从 start 这段文字的开头选到 end 这段文字的末尾（可以跨块） */
export async function selectBetween(window: Page, start: string, end: string): Promise<void> {
  await window.locator(".reader .ProseMirror").first().waitFor();
  await window.evaluate(
    ({ start: first, end: last }) => {
      interface TextNode {
        isText: boolean;
        text?: string;
      }
      interface TiptapLike {
        state: { doc: { descendants(visit: (node: TextNode, pos: number) => boolean | void): void } };
        view: { focus(): void };
        commands: { setTextSelection(range: { from: number; to: number }): boolean };
      }
      const editor = (document.querySelector(".reader .ProseMirror") as (HTMLElement & { editor?: TiptapLike }) | null)?.editor;
      if (!editor) {
        throw new Error("找不到正文的编辑器");
      }
      const find = (target: string) => {
        let found = -1;
        editor.state.doc.descendants((node, pos) => {
          if (found >= 0) {
            return false;
          }
          const at = node.isText ? (node.text ?? "").indexOf(target) : -1;
          if (at >= 0) {
            found = pos + at;
          }
          return true;
        });
        if (found < 0) {
          throw new Error(`正文里没有「${target}」`);
        }
        return found;
      };
      editor.commands.setTextSelection({ from: find(first), to: find(last) + last.length });
      editor.view.focus();
    },
    { start, end },
  );
}

/** 在正文末尾打字 */
export async function typeAtEnd(window: Page, text: string): Promise<void> {
  await window.locator(".reader .ProseMirror").click();
  await window.keyboard.press("Control+End");
  await window.keyboard.type(text);
}

// 原生菜单不在 DOM 内。截获这一次菜单弹出，点选它实际注册的条目。
export async function choose(app:ElectronApplication, row:Locator, label:string) {
  await app.evaluate(({ Menu }, choice) => {
    const original = Menu.prototype.popup;
    Menu.prototype.popup = function(options) {
      Menu.prototype.popup = original;
      const item = this.items.find(entry => entry.label === choice);
      if (item) Reflect.apply(item.click, item, []);
      options?.callback?.();
    };
  }, label);
  await row.click({ button:"right" });
}

/** CAP-01 原有六类资料仍可从首页直达。 */
export async function openOriginals(page:Page,title:string,selected=title){
  await page.getByRole("button",{name:"首页",exact:true}).click();
  await page.locator(".sb-home .sb-card b").filter({hasText:exact(title)}).click();
  await expect(page.locator(".toolbar .title")).toHaveText(selected);
}
