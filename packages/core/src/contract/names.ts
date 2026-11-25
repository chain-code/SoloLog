import filenamify from "filenamify";

/**
 * 文件名整理（通用规则 5，L-7、L-8、L-11）。界面预览文件名和 core 新建、重命名都用这一份。
 * 先按我们的规则去掉首尾的空白、.md、开头的 .、末尾的 . 和空格；Windows 上的非法字符和保留名交给 filenamify；
 * 最后空白换成 -、连续的 - 合成一个。整理后为空时返回空串，调用方报「文件名无效」。
 */
export function cleanName(input: string): string {
  const trimmed = input
    .trim()
    .replace(/\.md$/i, "")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[.\s]+$/, "");
  if (!trimmed) {
    return "";
  }
  const name = filenamify(trimmed, { replacement: "-", maxLength: 120 })
    .replace(/\s+/g, "-")
    .replace(/-{2,}/g, "-");
  return /^[-.]*$/.test(name) ? "" : name;
}

/**
 * 正文里的图片地址里有特殊意思的字符（空白、# % ? ( ) [ ] { } < > ^ ` ' "）：插进正文的是不转义的相对路径，
 * 图片目录（C-3）和图片文件名（E-10）里都不能有，否则地址会断或者指到别处。
 */
export const URL_SPECIAL = /[\s#%?()[\]{}<>^`'"]/;

/** 图片文件名里的文章名（E-10）：按通用规则 5 整理，再把 URL_SPECIAL 里的字符换成 -；整理后为空时返回空串 */
export function imageBaseName(articleName: string): string {
  return cleanName(articleName)
    .replace(new RegExp(URL_SPECIAL.source, "g"), "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** 文章的文件名：整理后补上 .md；整理后为空时返回空串 */
export function articleFileName(input: string): string {
  const name = cleanName(input);
  return name ? `${name}.md` : "";
}
