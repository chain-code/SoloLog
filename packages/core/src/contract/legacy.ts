/** RES-06、07 只认文库根层的这两份原文件。 */
export const ABOUT_PATH = "about/_index.md";
export const LEGACY_BOOKMARKS_PATH = "开源项目收藏/_index.md";

export function isStandalonePage(path: string): boolean {
  return path === ABOUT_PATH || path === LEGACY_BOOKMARKS_PATH;
}

export interface LegacyLink {
  group: string;
  label: string;
  url: string;
  repository?: string;
}

function repository(target: URL) {
  if (target.host !== "github.com") return;
  const match = /^\/([\w-]+\/[\w.-]+)(?:\/|$)/.exec(target.pathname);
  if (!match) return;
  const slug = match[1].replace(/\.git$/i,"");
  if (!/\/\.*$/.test(slug)) return slug;
}

function parseLink(group: string, label: string, address: string): LegacyLink | undefined {
  const target = URL.parse(address);
  if (!target || !/^https?:$/.test(target.protocol) || target.username || target.password) return;
  if (target.searchParams.has("wework_cfm_code")) target.searchParams.delete("wework_cfm_code");
  return { group, label: label.trim() || target.host, url: target.href, repository: repository(target) };
}

/** 旧页是分栏中的 Markdown 标题和链接列表，标题前可带列表标记。 */
export function legacyLinks(body: string): LegacyLink[] {
  const rows: LegacyLink[] = [];
  let group = "其他";
  for (const line of body.split(/\r?\n/)) {
    const heading = /^\s*(?:[-*+]\s+)?#{1,6}\s+(.+)/.exec(line);
    if (heading) group = heading[1].replace(/\s*\{[^}]*\}\s*$/, "").trim();
    for (const match of line.matchAll(/(?<!!)\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/gi)) {
      const link = parseLink(group, match[1], match[2]);
      if (link) rows.push(link);
    }
  }
  return rows;
}
