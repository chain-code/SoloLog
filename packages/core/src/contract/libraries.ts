/** WS-07 共用阅读入口。只含六库的公开文案与图标键，不序列化桌面命令或本机路径。 */
export const LIBRARIES = [
  { key: "docs", title: "知识库", icon: "BookOpen", kind: "文章 · Markdown 文档", description: "按目录阅读文章、笔记和技术文档。" },
  { key: "bookmarks", title: "开源收藏", icon: "Github", kind: "收藏卡 · 仓库与网页", description: "浏览仓库、图书、教程和网页，查看中文简介与来源。" },
  { key: "tools", title: "工具库", icon: "SquareTerminal", kind: "工具 · 网址或文件", description: "查看在线工具、程序、脚本与安装包的使用说明。" },
  { key: "skills", title: "Skills", icon: "Blocks", kind: "技能 · SKILL.md 与配套文件", description: "了解技能的适用场景、输入、操作步骤和输出示例。" },
  { key: "agents", title: "Agents", icon: "Bot", kind: "角色 · 指令与能力引用", description: "查看角色的职责、可用能力和使用示例。" },
  { key: "workflows", title: "工作流", icon: "Workflow", kind: "流程 · 有序步骤与交接", description: "按顺序查看每一步的执行者、输入、输出和人工确认点。" },
] as const;

export type LibraryKey = (typeof LIBRARIES)[number]["key"];

/** CAP-01 桌面组合入口，公开导航与原件地址不变。 */
export const ABILITY_TYPES = ["skill","agent","workflow"] as const;
export const ABILITY_LIBRARIES = ["skills","agents","workflows"] as const;
export function isAbilityLibrary(key?:LibraryKey){
  return ABILITY_LIBRARIES.some(value=>value===key);
}
