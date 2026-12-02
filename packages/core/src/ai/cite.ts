import path from "node:path";
import MarkdownIt from "markdown-it";
import type { AiAnswerPart } from "../contract/ai.ts";

/** 和阅读视图（Marko）一样认 HTML 的解析器：找代码块在哪几行 */
const parser = new MarkdownIt({ html: true });

/**
 * 代码以外的部分（[开始, 结束) 的位置）：代码块按 markdown-it 解析出的行认，行内代码按 CommonMark 的规则配对反引号。
 * 代码里的 `[a](b.md)` 不是链接
 */
function plainRanges(text: string): Array<[number, number]> {
  const lines = text.split("\n");
  const inCode = new Array<boolean>(lines.length).fill(false);
  for (const token of parser.parse(text, {})) {
    if ((token.type === "fence" || token.type === "code_block") && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) {
        inCode[line] = true;
      }
    }
  }
  const ranges: Array<[number, number]> = [];
  let offset = 0;
  let blockStart = -1;
  const flush = (end: number) => {
    if (blockStart >= 0) {
      ranges.push(...outsideInlineCode(text, blockStart, end));
      blockStart = -1;
    }
  };
  lines.forEach((line, index) => {
    if (inCode[index]) {
      flush(offset);
    } else if (blockStart < 0) {
      blockStart = offset;
    }
    offset += line.length + 1;
  });
  flush(text.length);
  return ranges;
}

/** 一段文字里行内代码以外的部分：一串反引号开头，要有一样长的一串收尾，找不到就只是普通的反引号 */
function outsideInlineCode(text: string, start: number, end: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let plainStart = start;
  let index = start;
  while (index < end) {
    if (text[index] === "\\") {
      index += 2;
      continue;
    }
    if (text[index] !== "`") {
      index += 1;
      continue;
    }
    let open = index;
    while (open < end && text[open] === "`") {
      open += 1;
    }
    const length = open - index;
    let close = -1;
    for (let at = open; at < end; ) {
      if (text[at] !== "`") {
        at += 1;
        continue;
      }
      let after = at;
      while (after < end && text[after] === "`") {
        after += 1;
      }
      if (after - at === length) {
        close = at;
        break;
      }
      at = after;
    }
    if (close < 0) {
      index = open;
      continue;
    }
    ranges.push([plainStart, index]);
    index = close + length;
    plainStart = index;
  }
  ranges.push([plainStart, end]);
  return ranges.filter(([from, to]) => to > from);
}

/** 回答的文字，不带以前的引用标记（追问时放进提示词：以前的对话里有，编号对这一轮没有意义） */
export function answerText(answer: readonly AiAnswerPart[]): string {
  return answer.map((part) => part.text).join("");
}

/** 行内链接的地址：`](地址` 或 `](<地址>`（后面的标题、右括号不动） */
const LINK_TARGET = /\]\(\s*(?:<([^<>\n]*)>|([^\s()<>]+))/g;

/** 地址里会让链接断开或者被当成别的的字符：编码掉，不用尖括号（存的时候代码以外的 < 会写成 &lt;，7.4 节） */
function encodeLinkPart(text: string, pattern: RegExp): string {
  return text.replace(pattern, (char) => (char === "(" ? "%28" : char === ")" ? "%29" : encodeURIComponent(char)));
}

/** 一个链接的新地址；不是指向知识库文章的相对链接时是 null（不改） */
function rebaseTarget(raw: string, sectionPath: string): string | null {
  const hash = raw.indexOf("#");
  const target = hash >= 0 ? raw.slice(0, hash) : raw;
  if (!/\.md$/i.test(target) || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) {
    return null;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(target);
  } catch {
    return null;
  }
  const docPath = path.posix.normalize(decoded.replace(/\\/g, "/"));
  if (docPath === ".." || docPath.startsWith("../")) {
    return null;
  }
  const relative = path.posix.relative(sectionPath || ".", docPath) || path.posix.basename(docPath);
  const link = relative
    .split("/")
    .map((segment) => encodeLinkPart(segment, /[%#?()<>\s]/g))
    .join("/");
  // 小节照原样（可能已经编码过），只编码会让链接断开的
  return hash >= 0 ? `${link}#${encodeLinkPart(raw.slice(hash + 1), /[()<>\s]/g)}` : link;
}

/**
 * 存为文章时，回答里指向文章的链接按新文章所在的目录（sectionPath，相对 docs/）改写（A-6，docs/architecture.md 7.4 节）：
 * AI 写的路径相对 docs/，不改的话放进别的目录就指不到了。只改代码以外的行内链接，地址是相对路径、以 .md 结尾
 * （# 后面的小节留着）、解码后不跑出 docs/ 的；网址、以 / 开头的不动
 */
export function rebaseNoteLinks(markdown: string, sectionPath: string): string {
  let result = "";
  let last = 0;
  for (const [from, to] of plainRanges(markdown)) {
    for (const match of markdown.slice(from, to).matchAll(LINK_TARGET)) {
      const raw = match[1] ?? match[2] ?? "";
      const rebased = rebaseTarget(raw, sectionPath);
      if (rebased === null) {
        continue;
      }
      // 地址（尖括号的连尖括号）在这次匹配的末尾
      const length = match[1] !== undefined ? raw.length + 2 : raw.length;
      const start = from + match.index + match[0].length - length;
      result += markdown.slice(last, start) + rebased;
      last = start + length;
    }
  }
  return result + markdown.slice(last);
}
