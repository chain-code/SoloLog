/**
 * 在一段 Markdown 原文里找行内链接，按改过的文字、地址写回（R-5 的小窗，docs/architecture.md 0.3 节「自己写的」）。
 * 只认 `[文字](地址 "标题")`：按 CommonMark 的规则跳过转义、行内代码、`<…>`，方括号、圆括号要配对；图片不算链接，
 * 套在图片外面的链接算。认不出的返回 null，由界面把光标放进去改源码。
 */
export interface InlineLink {
  /** 整个链接在原文里的范围 */
  from: number;
  to: number;
  /** 「文字」的原文 */
  text: string;
  /** 地址的原文（可能带尖括号、反斜杠转义） */
  rawUrl: string;
  /** 地址 */
  url: string;
  /** 地址后面的标题，连同它前面的空白；没有时是空的 */
  title: string;
}

/** 反斜杠后面是这些字符时才是转义 */
const PUNCTUATION = "!-/:-@[-`{-~";
const ESCAPE = new RegExp(`\\\\([${PUNCTUATION}])`, "g");
const ESCAPED_AHEAD = new RegExp(`\\\\(?=[${PUNCTUATION}]|$)`, "g");
const IS_PUNCTUATION = new RegExp(`[${PUNCTUATION}]`);
/** 自动链接、邮箱、HTML 标签、注释：里面的括号不算 */
const ANGLE = /<(?:[a-z][a-z0-9+.-]{1,31}:[^\s<>]*|[^\s@<>]+@[^\s@<>]+|\/?[a-z][^<>]*|!--[\s\S]*?--)>/iy;
const BACKTICKS = /`+/y;
const SPACES = /\s*/y;

/** 从 at 开始匹配（粘性的正则），返回匹配到哪里；没匹配上返回 at */
function matchEnd(pattern: RegExp, source: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(source) ? pattern.lastIndex : at;
}

/** at 处是反引号：返回行内代码后面的位置；没有配对的就只跳过这几个反引号 */
function skipCode(source: string, at: number): number {
  const open = matchEnd(BACKTICKS, source, at);
  for (let next = source.indexOf("`", open); next >= 0; ) {
    const close = matchEnd(BACKTICKS, source, next);
    if (close - next === open - at) {
      return close;
    }
    next = source.indexOf("`", close);
  }
  return open;
}

/** 地址（open 是左括号的位置）：到空白或右括号为止，里面的圆括号要配对；写在尖括号里的到 > 为止 */
function urlEnd(source: string, from: number): number | null {
  let at = from;
  if (source[at] === "<") {
    for (at += 1; at < source.length && source[at] !== ">"; at += source[at] === "\\" ? 2 : 1) {
      if (source[at] === "<" || source[at] === "\n") {
        return null;
      }
    }
    return source[at] === ">" ? at + 1 : null;
  }
  let depth = 0;
  while (at < source.length) {
    const char = source[at] ?? "";
    if (char === "\\" && IS_PUNCTUATION.test(source[at + 1] ?? "")) {
      at += 2;
      continue;
    }
    if (/\s/.test(char) || (char === ")" && depth === 0)) {
      break;
    }
    depth += char === "(" ? 1 : char === ")" ? -1 : 0;
    at += 1;
  }
  return depth === 0 ? at : null;
}

/** `]` 后面的 `(地址 "标题")`；open 是左括号的位置 */
function parseTail(source: string, open: number): Pick<InlineLink, "to" | "rawUrl" | "title"> | null {
  const urlFrom = matchEnd(SPACES, source, open + 1);
  const urlTo = urlEnd(source, urlFrom);
  if (urlTo === null) {
    return null;
  }
  const rawUrl = source.slice(urlFrom, urlTo);
  let at = matchEnd(SPACES, source, urlTo);
  let title = "";
  const quote = source[at] ?? "";
  if (at > urlTo && quote && `"'(`.includes(quote)) {
    const close = quote === "(" ? ")" : quote;
    for (at += 1; at < source.length && source[at] !== close; at += source[at] === "\\" ? 2 : 1);
    if (source[at] !== close) {
      return null;
    }
    title = source.slice(urlTo, at + 1);
    at = matchEnd(SPACES, source, at + 1);
  }
  return source[at] === ")" ? { to: at + 1, rawUrl, title } : null;
}

function unescapeUrl(rawUrl: string): string {
  const inner = rawUrl.startsWith("<") && rawUrl.endsWith(">") ? rawUrl.slice(1, -1) : rawUrl;
  return inner.replace(ESCAPE, "$1");
}

/** 原文里包着 offset 这个位置的行内链接 */
export function inlineLinkAt(source: string, offset: number): InlineLink | null {
  const openers: Array<{ at: number; image: boolean; active: boolean }> = [];
  let at = 0;
  while (at < source.length) {
    const char = source[at];
    if (char === "\\") {
      at += 2;
    } else if (char === "`") {
      at = skipCode(source, at);
    } else if (char === "<") {
      at = Math.max(at + 1, matchEnd(ANGLE, source, at));
    } else if (char === "[") {
      openers.push({ at, image: source[at - 1] === "!" && source[at - 2] !== "\\", active: true });
      at += 1;
    } else if (char === "]") {
      const opener = openers.pop();
      at += 1;
      const tail = opener?.active && source[at] === "(" ? parseTail(source, at) : null;
      if (!opener || !tail) {
        continue;
      }
      if (!opener.image) {
        if (opener.at < offset && offset < tail.to) {
          return { from: opener.at, ...tail, text: source.slice(opener.at + 1, at - 1), url: unescapeUrl(tail.rawUrl) };
        }
        // 链接里不能再有链接：外面还没配上的左方括号不再算
        openers.forEach((item) => {
          item.active &&= item.image;
        });
      }
      at = tail.to;
    } else {
      at += 1;
    }
  }
  return null;
}

/** 「文字」里的方括号没配对时都转义；结尾的反斜杠不能把右方括号吃掉 */
function escapeText(text: string): string {
  let depth = 0;
  let balanced = true;
  for (let at = 0; at < text.length; ) {
    const char = text[at];
    if (char === "\\") {
      at += 2;
      continue;
    }
    if (char === "`") {
      at = skipCode(text, at);
      continue;
    }
    depth += char === "[" ? 1 : char === "]" ? -1 : 0;
    balanced &&= depth >= 0;
    at += 1;
  }
  const escaped = balanced && depth === 0 ? text : text.replace(/(\\[\s\S])|[[\]]/g, (match, pair: string | undefined) => pair ?? `\\${match}`);
  const trailing = /\\*$/.exec(escaped)?.[0].length ?? 0;
  return trailing % 2 === 1 ? `${escaped}\\` : escaped;
}

/** 地址写成 Markdown 里的样子：有空白、圆括号没配对、带尖括号的写在 <…> 里 */
function formatUrl(url: string): string {
  const escaped = url.replace(ESCAPED_AHEAD, "\\\\");
  return !/[<>]/.test(url) && urlEnd(escaped, 0) === escaped.length ? escaped : `<${escaped.replace(/[<>\n]/g, encodeURIComponent)}>`;
}

/**
 * 换了文字、地址以后的原文；没改的那一样原样留着。inCell：在表格的格子里，竖线要转义，不然就成了分格的。
 */
export function withLink(link: InlineLink, change: { text: string; url: string }, inCell = false): string {
  const cell = (value: string) => (inCell ? value.replace(/(\\[\s\S])|\|/g, (_match, pair: string | undefined) => pair ?? "\\|") : value);
  const text = change.text === link.text ? link.text : cell(escapeText(change.text));
  const url = change.url === link.url ? link.rawUrl : formatUrl(inCell ? change.url.replaceAll("|", "%7C") : change.url);
  return `[${text}](${url}${link.title})`;
}
