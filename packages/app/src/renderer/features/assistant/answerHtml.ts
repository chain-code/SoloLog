import type { AiAnswerPart } from "@sololog/core/contract";
import DOMPurify from "dompurify";
import MarkdownIt from "markdown-it";

/**
 * 回答的渲染（A-2、A-3）：markdown-it 排版（不认 HTML：回答里的 HTML 原样当文字显示），再经 DOMPurify 清理。
 * 引用标记先写成两个私用区字符包着的编号，排完版再换成上标的链接（data-cite），点了打开出处。
 * 不显示图片（X-6）：回答里的外链图片会自动去请求模型给的地址，地址里能带上问题、片段——
 * 知识库里藏一段提示词注入就能把内容带出去。`![说明](地址)` 显示成链接文字，要点了才由系统浏览器打开。
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: false }).disable("image");

/** 只放行 Markdown 排版用得到的标签和属性：没有 img、video 这类会自己加载的，也没有 style（CSS 的 url() 同样会去请求） */
const ALLOWED_TAGS = [
  "p", "br", "hr", "strong", "em", "s", "del", "code", "pre", "blockquote", "ul", "ol", "li", "a",
  "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "sup", "span",
];
const ALLOWED_ATTR = ["href", "title", "class", "data-cite", "start"];
const OPEN = "";
const CLOSE = "";
const MARKER = /(\d+)/g;

/** 回答的 Markdown 源：每段文字后面接上它引用的出处编号 */
export function answerSource(parts: readonly AiAnswerPart[]): string {
  return parts.map((part) => `${part.text}${part.cites.map((n) => `${OPEN}${n}${CLOSE}`).join("")}`).join("");
}

/** 把引用标记换成上标链接（排完版的 HTML 上换） */
export function withCiteMarks(html: string): string {
  return html.replace(MARKER, (_match, n: string) => `<sup class="cite"><a href="#cite-${n}" data-cite="${n}">${n}</a></sup>`);
}

function sanitize(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_TAGS, ALLOWED_ATTR });
}

/** 排版（还没清理）：单独导出给测试（DOMPurify 要 DOM，Node 里跑不了） */
export function renderMarkdown(source: string): string {
  return markdown.render(source);
}

/** 完成的回答：带引用标记 */
export function answerHtml(parts: readonly AiAnswerPart[]): string {
  return sanitize(withCiteMarks(renderMarkdown(answerSource(parts))));
}

/** 生成中的文字（还没有引用）、写作辅助的结果等 */
export function markdownHtml(text: string): string {
  return sanitize(renderMarkdown(text));
}
