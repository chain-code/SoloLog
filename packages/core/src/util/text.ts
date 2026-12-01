export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** 去掉 .md 后缀，不分大小写（L-1 的标题） */
export function stripMarkdownExtension(name: string): string {
  return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 一行 JSON（AI 工具的流式输出，一行一个事件）：是对象就返回，不是（空行、普通文字、坏的 JSON）返回 null */
export function jsonObjectOf(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(stripBom(line));
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}
