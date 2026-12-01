import { app, Menu } from "electron";

/**
 * 应用菜单：Windows 不要菜单栏；macOS 要有标准菜单，否则 ⌘C、⌘V 这些快捷键不起作用。
 * 「设置…」（U-2）执行界面里登记的命令：runCommand 把命令的 id 推给界面（app.command 事件）。
 * 按 ⌘, 时界面先收到按键、自己处理掉了（preventDefault），菜单就不再触发。
 */
export function installMenu(isDev: boolean, runCommand: (id: string) => void): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const name = app.getName();
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: name,
      submenu: [
        { role: "about", label: `关于 ${name}` },
        { type: "separator" },
        { label: "设置…", accelerator: "Command+,", click: () => runCommand("app.settings") },
        { type: "separator" },
        { role: "hide", label: `隐藏 ${name}` },
        { role: "hideOthers", label: "隐藏其他" },
        { role: "unhide", label: "全部显示" },
        { type: "separator" },
        { role: "quit", label: `退出 ${name}` },
      ],
    },
    {
      label: "编辑",
      submenu: [
        { role: "undo", label: "撤销" },
        { role: "redo", label: "重做" },
        { type: "separator" },
        { role: "cut", label: "剪切" },
        { role: "copy", label: "拷贝" },
        { role: "paste", label: "粘贴" },
        { role: "selectAll", label: "全选" },
      ],
    },
    {
      label: "窗口",
      submenu: [
        { role: "minimize", label: "最小化" },
        { role: "zoom", label: "缩放" },
        { role: "togglefullscreen", label: "进入全屏" },
        ...(isDev ? [{ role: "toggleDevTools" as const, label: "开发者工具" }] : []),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
