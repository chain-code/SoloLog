import { Document, isMap, isScalar, isSeq, type Pair, parseDocument, Scalar, type YAMLMap } from "yaml";
import { AppError } from "../contract/errors.ts";

/** 一个字段的新值；undefined 表示删掉这个字段 */
export type FieldValue = string | number | boolean | string[] | undefined;

const OPEN_PATTERN = /^---\r?\n/;
const CLOSE_PATTERN = /\r?\n---(?:\r?\n|$)/;

/** 文件用的换行符（E-3）：按第一个换行算；换行符混用的文件以第一行为准 */
export function detectEol(text: string): "\n" | "\r\n" {
  const index = text.indexOf("\n");
  return index > 0 && text[index - 1] === "\r" ? "\r\n" : "\n";
}

/** 多行的文字用双引号写成一行（\n 转义），改字段时只动这一行 */
function quoteMultiline(node: unknown): void {
  if (isScalar(node) && typeof node.value === "string" && /[\r\n]/.test(node.value)) {
    node.type = Scalar.QUOTE_DOUBLE;
  }
}

/**
 * 一个值写在「字段: 值」里的文字：交给 yaml 按映射里的值输出，要不要加引号、怎么转义由它决定
 * （比如「中文: 标题」「a #b」「123」都会加引号）。style 是原来的引号风格，能沿用就沿用。
 */
function valueText(value: string | number | boolean | string[], options: { style?: Scalar.Type; flow?: boolean } = {}): string {
  const document = new Document({ value });
  const node = (document.contents as YAMLMap).items[0]?.value;
  if (isScalar(node) && (options.style === Scalar.QUOTE_DOUBLE || options.style === Scalar.QUOTE_SINGLE)) {
    node.type = options.style;
  }
  quoteMultiline(node);
  if (isSeq(node)) {
    node.flow = options.flow ?? true;
    node.items.forEach(quoteMultiline);
  }
  return document
    .toString({ lineWidth: 0, flowCollectionPadding: false })
    .replace(/^value:[ ]?/, "")
    .replace(/\n$/, "");
}

function scalarText(value: string | number | boolean, style?: Scalar.Type): string {
  return typeof value === "string" ? valueText(value, style === undefined ? {} : { style }) : String(value);
}

/** 列表：流式写成 [a, b]；块式每项一行「- 值」，第二项起前面加 indent */
function seqText(values: string[], flow: boolean, indent: string, eol: string): string {
  if (flow || values.length === 0) {
    return valueText(values, { flow: true });
  }
  return values.map((item, index) => `${index === 0 ? "" : indent}- ${scalarText(item)}`).join(eol);
}

/** 在值的后面紧跟着注释（「字段: # 说明」）时，补一个空格隔开，不然 # 会连在值上 */
function spacedBeforeComment(rest: string): string {
  return rest.startsWith("#") ? " " : "";
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf("\n", offset - 1) + 1;
}

function lineEnd(text: string, offset: number): number {
  const index = text.indexOf("\n", offset);
  return index < 0 ? text.length : index + 1;
}

/**
 * 只改 front matter 里的几个字段（E-7、L-12，docs/architecture.md 3.2 节）：
 * 用 yaml 解析出每个字段在原文里的位置，只替换那一段文字；其余字段、注释、顺序、引号风格、换行符一字不动。
 * inner 是两行 --- 之间的内容。字段不存在时加在最后；值为 undefined 时连同那几行一起删掉。
 * YAML 有错误、或者不是「字段: 值」的格式时报 bad_request（这时属性面板不可用）；details.frontMatter 写明是哪一种，
 * 调用方（新建文章、外部工具）按场合换成能照着做的提示。
 */
export function editFrontMatterInner(inner: string, patch: Record<string, FieldValue>, eol: "\n" | "\r\n"): string {
  const document = parseDocument(inner, { keepSourceTokens: true });
  if (document.errors.length > 0) {
    throw new AppError("bad_request", "front matter 格式有误，先在 Typora 或编辑器里修好再改属性", { frontMatter: "invalid" });
  }
  const map = document.contents;
  if (map !== null && !isMap(map)) {
    throw new AppError("bad_request", "front matter 不是「字段: 值」的格式", { frontMatter: "notMapping" });
  }
  if (map?.flow) {
    throw new AppError("bad_request", "front matter 写成了一行的 {…}，先改成每个字段一行再改属性", { frontMatter: "inline" });
  }
  if (/^\.\.\.[ \t]*$/m.test(inner)) {
    throw new AppError("bad_request", "front matter 里有 ... 结束标记，先去掉再改属性", { frontMatter: "documentEnd" });
  }
  const pairs = (map?.items ?? []) as Pair[];
  const isEmpty = (value: FieldValue) => value === undefined || (Array.isArray(value) && value.length === 0);

  const present: Array<{ value: FieldValue; pair: Pair; at: number }> = [];
  const additions: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    // Hugo 读 front matter 时字段名不分大小写（Draft 和 draft 是同一个）
    const pair = pairs.find((item) => isScalar(item.key) && String(item.key.value).toLowerCase() === key.toLowerCase());
    if (pair) {
      present.push({ value, pair, at: (pair.key as Scalar).range?.[0] ?? 0 });
    } else if (!isEmpty(value)) {
      additions.push(Array.isArray(value) ? `${key}:${eol}${seqText(value, false, "  ", eol).replace(/^/, "  ")}` : `${key}: ${scalarText(value as string | number | boolean)}`);
    }
  }

  // 从后往前改，前面字段的位置不受影响
  let text = inner;
  for (const { value, pair, at } of present.sort((left, right) => right.at - left.at)) {
    const valueNode = pair.value as (Scalar & { flow?: boolean }) | null;
    if (isEmpty(value)) {
      // 删掉这个字段：从它那一行开头，到值的最后一行（含换行）
      const last = valueNode?.range ? Math.max(valueNode.range[1] - 1, at) : at;
      const from = lineStart(text, at);
      const to = lineEnd(text, last);
      if (to >= text.length && from > 0) {
        // 删的是最后几行：连同前面那个换行一起删，免得在结尾的 --- 前多出一个空行
        text = text.slice(0, text[from - 2] === "\r" ? from - 2 : from - 1);
      } else {
        text = text.slice(0, from) + text.slice(to);
      }
      continue;
    }
    const replacement = Array.isArray(value)
      ? seqText(value, valueNode ? !isSeq(valueNode) || Boolean(valueNode.flow) : true, "  ", eol)
      : scalarText(value as string | number | boolean, isScalar(valueNode) ? valueNode.type : undefined);
    if (!valueNode?.range) {
      // 「字段:」后面是空的：在冒号后面补上值（列表用流式写法，只占这一行）
      const colon = text.indexOf(":", (pair.key as Scalar).range?.[1] ?? at);
      const inline = Array.isArray(value) ? seqText(value, true, "", eol) : replacement;
      const rest = text.slice(colon + 1);
      text = `${text.slice(0, colon + 1)} ${inline}${spacedBeforeComment(rest)}${rest}`;
      continue;
    }
    const [start, valueEnd] = valueNode.range;
    if (start === valueEnd && isScalar(valueNode) && valueNode.value === null) {
      // 「字段:」后面是空的（空值也有位置，但长度是 0）：补一个空格再写值（列表用流式写法，只占这一行）
      const inline = Array.isArray(value) ? seqText(value, true, "", eol) : replacement;
      const gap = text[start - 1] === " " ? "" : " ";
      const rest = text.slice(start);
      text = `${text.slice(0, start)}${gap}${inline}${spacedBeforeComment(rest)}${rest}`;
      continue;
    }
    let end = valueEnd;
    // 块列表的结束位置包含最后一项后面的换行，留着它
    while (end > start && (text[end - 1] === "\n" || text[end - 1] === "\r")) {
      end -= 1;
    }
    let indented = replacement;
    if (Array.isArray(value) && isSeq(valueNode) && !valueNode.flow) {
      const indent = text.slice(lineStart(text, start), start);
      indented = seqText(value, false, indent, eol);
    }
    text = text.slice(0, start) + indented + text.slice(end);
  }

  if (additions.length > 0) {
    const head = text.length === 0 || text.endsWith("\n") ? text : `${text}${eol}`;
    text = `${head}${additions.join(eol)}`;
  }
  return text;
}

export interface SplitFile {
  /** 文件开头的 BOM（写回时保留） */
  bom: string;
  /** 开头的 --- 行，含换行；没有 front matter 时为空串 */
  open: string;
  /** 两行 --- 之间的内容；没有 front matter 时为 null */
  inner: string | null;
  /** 结尾的 --- 行，含它前后的换行；没有 front matter 时为空串 */
  close: string;
  body: string;
  eol: "\n" | "\r\n";
}

/** 拆文件：BOM、front matter 的内容、正文、换行符。分隔的 --- 行原样留着，拼回去逐字节不变 */
export function splitFile(content: string): SplitFile {
  const bom = content.startsWith("﻿") ? "﻿" : "";
  const text = content.slice(bom.length);
  const eol = detectEol(text);
  const none: SplitFile = { bom, open: "", inner: null, close: "", body: text, eol };
  const open = OPEN_PATTERN.exec(text);
  if (!open) {
    return none;
  }
  const rest = text.slice(open[0].length);
  // 空的 front matter：第二行就是 ---
  const emptyClose = /^---(?:\r?\n|$)/.exec(rest);
  if (emptyClose) {
    return { bom, open: open[0], inner: "", close: emptyClose[0], body: rest.slice(emptyClose[0].length), eol };
  }
  const close = CLOSE_PATTERN.exec(rest);
  if (!close) {
    return none;
  }
  return {
    bom,
    open: open[0],
    inner: rest.slice(0, close.index),
    close: close[0],
    body: rest.slice(close.index + close[0].length),
    eol,
  };
}

/**
 * 拼回文件。空的 front matter（两行 --- 紧挨着）改过以后有了内容，
 * 结尾的 --- 前面没有换行，这时补一个，免得 --- 接在最后一个字段的后面
 */
export function joinFile(file: SplitFile): string {
  if (file.inner === null) {
    return file.bom + file.body;
  }
  const needsBreak = file.inner !== "" && !file.inner.endsWith("\n") && !/^\r?\n/.test(file.close);
  return file.bom + file.open + file.inner + (needsBreak ? file.eol : "") + file.close + file.body;
}

/** 给没有 front matter 的文件补上一段（E-3）：rendered 是按模板生成的完整 front matter，和正文之间空一行 */
export function withNewFrontMatter(file: SplitFile, rendered: string): SplitFile {
  const parsed = splitFile(withEol(rendered, file.eol));
  if (parsed.inner === null) {
    throw new Error("文章模板不是以 --- 开头、--- 结尾的 front matter");
  }
  const body = file.body.replace(/^(\r?\n)+/, "");
  return { ...file, open: parsed.open, inner: parsed.inner, close: `${parsed.close}${file.eol}`, body };
}

/** 正文统一成文件原来的换行符（E-3） */
export function withEol(text: string, eol: "\n" | "\r\n"): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return eol === "\n" ? normalized : normalized.replace(/\n/g, "\r\n");
}
