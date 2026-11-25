// 界面装在 Marko 编辑器上的插件（标题的 id、本文锚点、浮出的 AI 写作菜单）和 Marko 要用同一份 Tiptap / ProseMirror
// （docs/architecture.md 11.4 节）：两份的话，界面造的 Plugin、Decoration 过不了 Marko 那份 ProseMirror 的 instanceof，
// 标题的 id、锚点都会坏。按 package-lock.json 查这几个包在依赖树里各只有一份。npm run check 里跑；npm run marko:update 换完包也跑
import { readFileSync } from "node:fs";

const PACKAGES = [
  "@tiptap/core",
  "@tiptap/pm",
  "@tiptap/vue-3",
  "@tiptap/extension-bubble-menu",
  "prosemirror-model",
  "prosemirror-state",
  "prosemirror-transform",
  "prosemirror-view",
];

const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
const installed = Object.entries(lock.packages ?? {});
let failed = false;
for (const name of PACKAGES) {
  const copies = installed.filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`));
  if (copies.length !== 1) {
    failed = true;
    const list = copies.map(([key, value]) => `${key}@${value.version}`).join("、") || "没有装";
    console.error(`${name} 不是正好一份：${list}`);
  }
}
if (failed) {
  console.error("packages/app 里的 Tiptap 包要写成 Marko 装着的那个版本（npm run marko:update 会同步），再 npm install");
  process.exit(1);
}
console.log(`Tiptap / ProseMirror 各只有一份（${PACKAGES.length} 个包）`);
