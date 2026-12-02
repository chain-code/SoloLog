/** 英文、数字按单词切；中日韩文字先由它切开再重新组合（见 tokenize） */
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
/** 中日韩文字：汉字、假名、谚文 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;
/** 英文的词里连着的几段（fmt.Println、max_tokens、vue.js）：另外按这些符号拆开入索引 */
const WORD_JOINERS = /[._]+/;

/** 一段中文里相邻两个字的组合 */
function bigrams(chars: readonly string[], into: Set<string>): void {
  for (let index = 0; index + 1 < chars.length; index += 1) {
    into.add(`${chars[index]}${chars[index + 1]}`);
  }
}

/**
 * 建索引时一段连续的中文：相邻两个字的组合，再加上每一个字。查询里单独的一个字按原样找（queryWords）：
 * 按前缀找的话，「的」这种几乎每篇都有的字要展开成几千个组合，3000 篇时要 0.4 秒（M4 复核量的）；
 * 每个字都入索引，建索引、缓存多两成左右，单字查询快四倍。
 */
function indexCjkRun(run: string, into: Set<string>): void {
  const chars = [...run];
  bigrams(chars, into);
  for (const char of chars) {
    into.add(char);
  }
}

/** 建索引时英文、数字的词：整个词（小写），连着的几段再拆开（fmt.Println → fmt.println、fmt、println） */
function indexWord(word: string, into: Set<string>): void {
  const lower = word.toLowerCase();
  into.add(lower);
  if (WORD_JOINERS.test(lower)) {
    for (const part of lower.split(WORD_JOINERS)) {
      if (part) {
        into.add(part);
      }
    }
  }
}

/**
 * C++、C#、B+ 这类：ICU 把 + # 切成单独的标点，这里看紧跟在第 index 个词后面的一两个 + 或一个 #，返回要接上的部分。
 * 只给字母开头的英文词接（1+1 不算）。
 */
function symbolSuffix(segments: readonly Intl.SegmentData[], index: number): string {
  if (!/^[a-z]/i.test(segments[index]?.segment ?? "")) {
    return "";
  }
  const next = segments[index + 1];
  if (!next || next.isWordLike) {
    return "";
  }
  if (next.segment === "#") {
    return "#";
  }
  if (next.segment === "+") {
    const after = segments[index + 2];
    return after && !after.isWordLike && after.segment === "+" ? "++" : "+";
  }
  return "";
}

/**
 * ICU 切出的一个词里，中文和夹在中间的英文、数字分开：onCjk 收到中文的部分，onOther 收到别的部分。
 * 「Go语言」这种 ICU 可能切成一个词。
 */
function splitSegment(segment: string, onCjk: (run: string) => void, onOther: (word: string) => void): void {
  let last = 0;
  for (const match of segment.matchAll(CJK_RUN)) {
    const before = segment.slice(last, match.index);
    if (before) {
      onOther(before);
    }
    onCjk(match[0]);
    last = match.index + match[0].length;
  }
  const after = segment.slice(last);
  if (after) {
    onOther(after);
  }
}

/**
 * 建索引的切词（S-1，docs/architecture.md 6.2 节）：
 * - 英文、数字按单词切（交给 Intl.Segmenter），转小写；用 . _ 连着的另外拆开；
 * - 连续的中文不按词，按相邻两个字的组合，加上每一个字：ICU 的词典切词看上下文（「第一篇」切成「第 | 一篇」，
 *   单独的「第一」却是一个词），查询和文章的切法对不上就搜不到；两两组合和上下文无关，搜词的任何一部分都能命中。
 * 结果去重：每个片段里同一个词只算一次（排序不看词频，建索引快得多）。
 */
export function tokenize(text: string): string[] {
  const tokens = new Set<string>();
  let run = "";
  const flush = () => {
    if (run) {
      indexCjkRun(run, tokens);
      run = "";
    }
  };
  const segments = [...segmenter.segment(text)];
  for (const [index, { segment, isWordLike }] of segments.entries()) {
    if (!isWordLike) {
      flush();
      continue;
    }
    if (!CJK.test(segment)) {
      flush();
      indexWord(segment, tokens);
      // C++、C#：接上后面的符号再存一个（搜 C++ 不会搜出所有写着 c 的文章）
      const suffix = symbolSuffix(segments, index);
      if (suffix) {
        tokens.add(`${segment}${suffix}`.toLowerCase());
      }
      continue;
    }
    // 中文的词接着上一个词（ICU 把一段中文切成了几个词，这里重新连起来）；夹着英文的拆开
    splitSegment(
      segment,
      (cjk) => {
        run += cjk;
      },
      (word) => {
        flush();
        indexWord(word, tokens);
      },
    );
  }
  flush();
  return [...tokens];
}

/** 查询里的一个词：terms 要在同一个片段里一起出现；prefix 为真时最后一个按前缀找 */
export interface QueryWord {
  terms: string[];
  prefix: boolean;
}

/**
 * 查询的切词（S-1）：
 * - 英文、数字：整个词（小写）。最后一个词按前缀找（边输入边出结果）；只有一个字母、一个数字的不按前缀（能展开成几千个词，太慢）。
 * - 中文：按 ICU 切出的词，词内两两组合，不跨词——「向量数据库」→ 向量（向量）、数据库（数据、据库），文章里「向量」「数据库」
 *   分开写也能搜到。单个字的词并到同一段里相邻的词上：「第一篇」ICU 切成「第 | 一篇」，并成「第一篇」再组合，和文章那边对得上。
 *   并不了的（前后用空格、英文隔开的单个字）就找这个字：建索引时每个字都入了索引，在哪儿都找得到。
 * 词内的组合要在同一个片段里；不同的词可以在同一篇文章的不同片段里（service.ts 的 search 按文章合并）。
 */
export function queryWords(text: string): QueryWord[] {
  const words: QueryWord[] = [];
  let group: string[] = [];
  const flush = () => {
    const merged: string[] = [];
    for (let index = 0; index < group.length; index += 1) {
      const word = group[index] ?? "";
      if ([...word].length === 1 && index + 1 < group.length) {
        group[index + 1] = `${word}${group[index + 1] ?? ""}`;
        continue;
      }
      if ([...word].length === 1 && merged.length > 0) {
        merged[merged.length - 1] += word;
        continue;
      }
      merged.push(word);
    }
    for (const word of merged) {
      const chars = [...word];
      if (chars.length === 1) {
        words.push({ terms: [word], prefix: false });
      } else {
        const terms = new Set<string>();
        bigrams(chars, terms);
        words.push({ terms: [...terms], prefix: false });
      }
    }
    group = [];
  };
  const other = (word: string) => {
    flush();
    words.push({ terms: [word.toLowerCase()], prefix: false });
  };
  const segments = [...segmenter.segment(text)];
  for (const [index, { segment, isWordLike }] of segments.entries()) {
    if (!isWordLike) {
      flush();
      continue;
    }
    if (!CJK.test(segment)) {
      other(`${segment}${symbolSuffix(segments, index)}`);
      continue;
    }
    splitSegment(segment, (cjk) => group.push(cjk), other);
  }
  flush();
  const last = words.at(-1);
  const lastTerm = last?.terms.at(-1) ?? "";
  if (last && !CJK.test(lastTerm) && lastTerm.length > 1) {
    last.prefix = true;
  }
  return words;
}
