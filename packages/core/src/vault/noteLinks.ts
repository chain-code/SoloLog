import path from "node:path";
import MarkdownIt from "markdown-it";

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

/** 只接受长度和开头完全相同的一串反引号。 */
function closingTicks(text:string, start:number, end:number, length:number):number {
  for (let at = start; at < end; ) {
    if (text[at] !== "`") {
      at += 1;
      continue;
    }
    let after = at;
    while (after < end && text[after] === "`") {
      after += 1;
    }
    if (after - at === length) return at;
    at = after;
  }
  return -1;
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
    const close = closingTicks(text,open,end,length);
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

/** 行内链接的地址：`](地址` 或 `](<地址>`（后面的标题、右括号不动） */
const LINK_TARGET = /\]\(\s*(?:<([^<>\n]*)>|([^\s()<>]+))/g;

/** 地址里会让链接断开或者被当成别的的字符：编码掉，不用尖括号（存的时候代码以外的 < 会写成 &lt;，7.4 节） */
function encodeLinkPart(text: string, pattern: RegExp): string {
  return text.replace(pattern, (char) => (char === "(" ? "%28" : char === ")" ? "%29" : encodeURIComponent(char)));
}

function localArticle(target:string):string | null {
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
  return docPath;
}

/** 一个链接的新地址；不是指向知识库文章的相对链接时是 null（不改） */
function rebaseTarget(raw: string, sectionPath: string): string | null {
  const hash = raw.indexOf("#");
  const docPath = localArticle(hash >= 0 ? raw.slice(0, hash) : raw);
  if (docPath === null) return null;
  const relative = path.posix.relative(sectionPath || ".", docPath) || path.posix.basename(docPath);
  const link = relative
    .split("/")
    .map((segment) => encodeLinkPart(segment, /[%#?()<>\s]/g))
    .join("/");
  // 小节照原样（可能已经编码过），只编码会让链接断开的
  return hash >= 0 ? `${link}#${encodeLinkPart(raw.slice(hash + 1), /[()<>\s]/g)}` : link;
}

/** 对每段普通文字一次完成改写，避免长度变化后复用旧偏移。 */
export function mapPlainText(markdown: string, transform: (plain: string) => string): string {
  let result = "";
  let last = 0;
  for (const [from, to] of plainRanges(markdown)) {
    result += markdown.slice(last, from) + transform(markdown.slice(from, to));
    last = to;
  }
  return result + markdown.slice(last);
}

/** 输入为代码以外的 Markdown。只替换链接目标，保留标题、空白和小节。 */
export function rebasePlainLinks(plain: string, sectionPath: string): string {
  return plain.replace(LINK_TARGET, (match: string, bracketed: string | undefined, bare: string) => {
    const raw = bracketed ?? bare;
    const target = rebaseTarget(raw, sectionPath);
    if (target === null) return match;
    const length = bracketed === undefined ? raw.length : raw.length + 2;
    return match.slice(0, -length) + target;
  });
}

/** A-6 回答待办里的文章链接相对 docs/，归档时才确定目录。 */
export function rebaseNoteLinks(markdown: string, sectionPath: string): string {
  return mapPlainText(markdown, plain => rebasePlainLinks(plain, sectionPath));
}
