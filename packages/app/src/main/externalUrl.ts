const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/** 外部链接只允许 http、https、mailto，交给系统浏览器打开（R-5、X-3） */
export function isAllowedExternalUrl(url: string): boolean {
  try {
    return ALLOWED_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}
