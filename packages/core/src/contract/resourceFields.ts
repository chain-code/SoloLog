import { SKILL_FIELDS, SKILL_TABS } from "./skillFields.ts";

/** RES-01、04、05、07、08 双端按同序阅读。站点组装只选择允许公开的字段名。 */
export const RESOURCE_TABS = {
  tools: SKILL_TABS,
  skills: SKILL_TABS,
  agents: ["角色说明", "组成文件", "关联资源"],
  workflows: ["流程步骤", "组成文件", "关联资源"],
} as const;

export const RESOURCE_FIELDS = {
  tools: [
    { key: "url", title: "网址" },
    { key: "purpose", title: "用途" },
    { key: "platform", title: "适用平台" },
    { key: "version", title: "版本" },
    { key: "usage", title: "使用方法" },
    { key: "output", title: "输出示例" },
  ],
  skills: SKILL_FIELDS,
  agents: [
    { key: "role", title: "职责" },
    { key: "instructions", title: "角色指令" },
    { key: "permissions", title: "权限范围" },
    { key: "dependencies", title: "可用 Skill 和工具" },
    { key: "example", title: "使用示例" },
  ],
  workflows: [
    { key: "goal", title: "目标" },
    { key: "input", title: "初始输入" },
    { key: "steps", title: "操作步骤" },
  ],
  bookmarks: [
    { key: "description", title: "主要功能" },
    { key: "url", title: "原仓库" },
    { key: "stars", title: "Star" },
    { key: "forks", title: "Fork" },
    { key: "language", title: "语言" },
    { key: "license", title: "许可证" },
    { key: "pushedAt", title: "最近推送" },
    { key: "fetchedAt", title: "获取时间" },
    { key: "note", title: "个人备注" },
  ],
} as const;

// 来源只供阅读，保留在表单与 AI 可编辑字段之外。
export const TOOL_SOURCE_FIELD = { key: "sourceUrl", title: "来源" } as const;
export const RESOURCE_READING_FIELDS = {
  ...RESOURCE_FIELDS,
  tools: [...RESOURCE_FIELDS.tools, TOOL_SOURCE_FIELD],
} as const;

export const BOOKMARK_SORT = [
  { key: "saved", title: "默认排序" },
  { key: "name", title: "名称排序" },
  { key: "stars", title: "Star 数" },
  { key: "pushedAt", title: "最近推送" },
  { key: "recent", title: "最近添加" },
] as const;
export const TOOL_SORT = BOOKMARK_SORT.filter(item => item.key !== "stars" && item.key !== "pushedAt");

interface Snapshot {
  title?: string;
  added?: number;
  stars?: number;
  pushedAt?: string;
}

function textOrder(left = "", right = "") {
  return left.localeCompare(right, "zh-CN");
}

function descending(left = -1, right = -1) {
  return right - left;
}

/** 输入已按获准的收藏次序排列，同值保持原序。公开端只用获准集合内的顺序号。 */
export function bookmarkOrder(key: string, a: Snapshot, b: Snapshot): number {
  if (key === "name") return textOrder(a.title,b.title);
  if (key === "recent") return descending(a.added, b.added);
  if (key === "stars") return descending(a.stars, b.stars);
  if (key === "pushedAt") return textOrder(b.pushedAt,a.pushedAt);
  return 0;
}

const styles = {
  "GitHub 仓库": ["Code", "blue", ""],
  "PDF 图书": ["FileText", "rose", "PDF"],
  "在线图书": ["BookOpen", "blue", "在线阅读"],
  视频: ["Video", "rose", "视频"],
  教程: ["Layers", "purple", "在线学习"],
  文档: ["Library", "green", "在线查阅"],
  博客: ["BookMarked", "orange", "阅读文章"],
  网站: ["Globe", "orange", "网页"],
  软件项目: ["Boxes", "green", "GitHub"],
  网址工具: ["PencilRuler", "purple", "网站"],
  本地文件: ["HardDrive", "blue", "文件"],
} as const;

export const CARD_ICONS = Object.values(styles).map(([icon]) => icon);

interface CardSource {
  type: "tool" | "bookmark";
  title: string;
  url?: string;
  platform?: string;
  stars?: number;
  repository?: boolean;
}

function linkKind(url: URL, title: string): keyof typeof styles {
  if (/\.pdf$/i.test(url.pathname)) return "PDF 图书";
  if (/(^|\.)(youtube\.com|youtu\.be|bilibili\.com)$/.test(url.hostname)) return "视频";
  const label = title + " " + url.href;
  if (/图书|教材|编程|设计与实现|[-./]books?[-./]/i.test(label)) return "在线图书";
  if (/教程|入门|练习|设计模式|tutorial/i.test(label)) return "教程";
  if (/文档|手册|指南|标准库|docs?\/|wiki\.|guide\//i.test(label)) return "文档";
  if (/博客|blog\.|\/post\//i.test(label)) return "博客";
  return "网站";
}

function cardKind(item: CardSource, url?: URL): keyof typeof styles {
  if (!url) return "本地文件";
  if (item.type === "tool") return url.hostname === "github.com" ? "软件项目" : "网址工具";
  return item.repository ? "GitHub 仓库" : linkKind(url, item.title);
}

function cardSource(url: URL | undefined, platform = ""): string {
  if (!url) return platform;
  if (url.hostname === "github.com") return url.pathname.split("/").slice(1,3).join("/");
  return url.hostname.replace(/^www\./, "");
}

function shortStars(count?: number): string {
  if (count === undefined) return "";
  if (count < 1000) return String(count);
  return Number((count / 1000).toFixed(1)) + "k";
}

/** 仓库和网址工具缺少具体媒介，按名称补充图标。其余卡片保留媒介标识。 */
function artwork(kind: keyof typeof styles, title:string) {
  if (!["GitHub 仓库", "软件项目", "网址工具"].includes(kind)) return styles[kind];
  if (/视频|直播|电视|mp4|tv|tiktok/i.test(title)) return styles.视频;
  if (/数据库|数据集|database|studio/i.test(title)) return styles.软件项目;
  if (/图书|书集|教材|手册|book/i.test(title)) return styles.在线图书;
  if (/pdf|markdown|简历|文档|resume/i.test(title)) return styles["PDF 图书"];
  if (/json|代码|算法|编程|换算|速查/i.test(title)) return styles["GitHub 仓库"];
  if (/图库|图标|模板|font|流程图|process/i.test(title)) return styles.教程;
  return styles[kind];
}

/** RES-01、RES-07。类型只决定展示，不改变资源身份或公开范围。 */
export function resourceCard(item: CardSource) {
  const url = item.url ? new URL(item.url) : undefined;
  const kind = cardKind(item, url);
  const [icon, tone] = artwork(kind,item.title);
  const foot = styles[kind][2];
  return { kind, icon, tone, foot, source:cardSource(url, item.platform), stars:item.repository ? shortStars(item.stars) : "" };
}
