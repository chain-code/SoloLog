import MarkdownIt from "markdown-it";
import type { AiAnswerPart, AiSource, AiWebSource } from "../contract/ai.ts";

/** 交给 AI 的一个片段（按顺序编号 [1]、[2]……）和它的出处信息 */
export interface CitedChunk {
  path: string;
  title: string;
  heading: string;
  headingNo: number;
  private: boolean;
  text: string;
}

/** 出处带的原文最多这么多字（「当前文章」给的是整篇） */
const QUOTE_CHARS = 1500;

/** 和阅读视图（Marko）一样认 HTML 的解析器：找代码块在哪几行、取回答里的链接 */
const parser = new MarkdownIt({ html: true, linkify: true });

/**
 * 代码以外的部分（[开始, 结束) 的位置）：代码块按 markdown-it 解析出的行认，行内代码按 CommonMark 的规则配对反引号。
 * 代码里的 `arr[1]` 不是引用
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

/** 引用标记：[1]、[1][3]、[1, 3]、[1，3]；后面紧跟 ( 的是 Markdown 链接的文字，不算 */
const MARKER = /\[(\d{1,3}(?:\s*[,，、]\s*\d{1,3})*)\](?!\()/g;
/** 公式：$$…$$、\(…\)、\[…\]、$…$（两头挨着内容，后面不是数字，免得把价钱当公式） */
const MATH = /\$\$[\s\S]+?\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|\$(?=\S)[^$\n]*?\S\$(?!\d)/g;

/**
 * 回答里的 [n] 对回这一轮交给 AI 的片段（A-3，docs/architecture.md 7.2 节）。对不上的不是引用，原样留着（区间 [0, 255]、
 * 下标 a[0]……）：有 0 或者超出片段个数的、公式里的、前面隔着空格又一次写了几个的（「在 [1, 3] 之间」；几个引用挨着写成 [1][3]）。
 * 出处按第一次被引用的顺序重新编号（同一篇、同一个小节的几个片段算一个出处），每个出处带片段的原文。回答拆成「一段文字 +
 * 它后面的引用」，界面把引用画成上标，存为文章时写回 [n]。
 */
export function citeAnswer(text: string, chunks: readonly CitedChunk[]): { answer: AiAnswerPart[]; sources: AiSource[] } {
  const sources = new Map<string, AiSource>();
  const parts: AiAnswerPart[] = [];
  let last = 0;
  for (const [from, to] of plainRanges(text)) {
    const segment = text.slice(from, to);
    const math = [...segment.matchAll(MATH)].map((match) => [match.index, match.index + match[0].length] as const);
    for (const match of segment.matchAll(MARKER)) {
      const start = from + match.index;
      const numbers = (match[1] ?? "").split(/[,，、]/).map((raw) => Number(raw.trim()));
      if (
        numbers.some((n) => n < 1 || n > chunks.length) ||
        math.some(([open, close]) => match.index >= open && match.index < close) ||
        (numbers.length > 1 && /^\s?$/.test(text.slice(Math.max(0, start - 1), start)))
      ) {
        continue;
      }
      const before = text.slice(last, start);
      last = start + match[0].length;
      const cites: number[] = [];
      for (const number of numbers) {
        const chunk = chunks[number - 1];
        if (!chunk) {
          continue;
        }
        const key = `${chunk.path}#${chunk.headingNo}#${chunk.heading}`;
        let source = sources.get(key);
        if (!source) {
          source = {
            n: sources.size + 1,
            path: chunk.path,
            title: chunk.title,
            heading: chunk.heading,
            headingNo: chunk.headingNo,
            private: chunk.private,
            quote: chunk.text.length > QUOTE_CHARS ? `${chunk.text.slice(0, QUOTE_CHARS)}…` : chunk.text,
          };
          sources.set(key, source);
        }
        if (!cites.includes(source.n)) {
          cites.push(source.n);
        }
      }
      const previous = parts.at(-1);
      // 紧挨着的几个标记（[1][3]）记在同一段文字后面
      if (!before && previous) {
        previous.cites.push(...cites.filter((n) => !previous.cites.includes(n)));
      } else {
        parts.push({ text: before, cites });
      }
    }
  }
  if (last < text.length || parts.length === 0) {
    parts.push({ text: text.slice(last), cites: [] });
  }
  return { answer: parts, sources: [...sources.values()] };
}

/** 回答的文字，不带引用标记（追问时放进提示词：前面几轮的编号对不上这一轮的片段） */
export function answerText(answer: readonly AiAnswerPart[]): string {
  return answer.map((part) => part.text).join("");
}

/** AI 搜索的网上出处（A-4）：回答里的 http、https 链接（代码里的不算），同一个网址只算一次 */
export function webSourcesOf(text: string): AiWebSource[] {
  const found = new Map<string, AiWebSource>();
  for (const token of parser.parse(text, {})) {
    let href: string | null = null;
    let label = "";
    for (const child of token.children ?? []) {
      if (child.type === "link_open") {
        href = String(child.attrGet("href") ?? "");
        label = "";
      } else if (child.type === "link_close") {
        if (href && /^https?:\/\//i.test(href) && !found.has(href)) {
          found.set(href, { url: href, title: label.trim() || href });
        }
        href = null;
      } else if (href !== null && (child.type === "text" || child.type === "code_inline")) {
        label += child.content;
      }
    }
  }
  return [...found.values()];
}
