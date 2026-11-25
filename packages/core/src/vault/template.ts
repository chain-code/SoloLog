import dayjs from "dayjs";

/** front matter 里 date 的写法，和仓库里现有的一样（docs/architecture.md 2.2 节） */
export const DATE_FORMAT = "YYYY-MM-DD HH:mm:ss";

export function formatDate(date: Date): string {
  return dayjs(date).format(DATE_FORMAT);
}

/** 不加引号直接写进 YAML 也不会出错的标题：字母、数字开头，只有字母、数字、空格和 - _ . */
function plainSafe(value: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(value) && !/\s$/.test(value);
}

/** 标题放进模板的这个位置时怎么写：看它在这一行里是不是在引号里 */
function titleFor(whole: string, offset: number, title: string): string {
  const before = whole.slice(whole.lastIndexOf("\n", offset - 1) + 1, offset);
  if ((before.match(/(?<!\\)"/g) ?? []).length % 2 === 1) {
    // 双引号里：\ 和 " 转义（默认模板就是这样写的）
    return title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }
  if ((before.match(/'/g) ?? []).length % 2 === 1) {
    // 单引号里：单引号写两个
    return title.replace(/'/g, "''");
  }
  // 没有引号（模板写成 title: {{title}}，C-2 允许）：标题里有「: 」「[」「#」这类字符时写坏 YAML，加上双引号（M5 复核）
  return plainSafe(title) ? title : JSON.stringify(title);
}

/**
 * 按文章模板生成 front matter（C-2）：替换 {{title}}、{{date}}。标题按它在模板里的位置写：在双引号里转义 \ 和 "，
 * 在单引号里把 ' 写两个，不在引号里时不安全的标题加上双引号。结果以换行结尾。
 */
export function renderTemplate(template: string, title: string, now = new Date()): string {
  const text = template.replace(/\{\{title\}\}/g, (_match, offset: number, whole: string) => titleFor(whole, offset, title)).replaceAll("{{date}}", formatDate(now));
  return text.endsWith("\n") ? text : `${text}\n`;
}
