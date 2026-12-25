export const ARTICLE_HEADER = [
  "---",
  'title: "{{title}}"',
  "weight: 1",
  "# bookFlatSection: false",
  "# bookToc: true",
  "# bookHidden: false",
  "# bookCollapseSection: false",
  "# bookComments: false",
  "# bookSearchExclude: false",
  "---",
  "",
].join("\n");

/** RES-06、C-2 固定文章头。标题只插入一次，保留字面的占位符和换行。 */
export function renderTemplate(title: string, isPrivate = false): string {
  const header = ARTICLE_HEADER.replace('"{{title}}"', () => JSON.stringify(title));
  return isPrivate ? header.replace("\nweight:", "\ndraft: true\nweight:") : header;
}
