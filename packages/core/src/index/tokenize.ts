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

/** 查询里的全部词（快速打开、判断查询是不是空的用） */
export function tokenizeQuery(text: string): string[] {
  return [...new Set(queryWords(text).flatMap((word) => word.terms))];
}

/**
 * 问答检索的切词（A-2，docs/architecture.md 6.5 节）：问句是一整句话，ICU 切出的单个汉字多半是「的、是、了」这类虚词。
 * 搜索框那样把单字并到相邻的词上（「的共识」要求原文有「的共」）会漏掉相关的片段，所以这里丢掉单个汉字，
 * 多字的词照常两两组合；英文、数字整个词，不按前缀。整句只有单个汉字时才保留它们。
 * 检索按「命中了几个词」排，所以：重复的词只算一次；问句里常见的虚词（the、how，「什么」「如何」）不算，不然
 * 命中「how」「does」的片段会排到前面；只看问题的前 1000 字、最多 32 个词（贴进来一大段时不切出几千个词）。
 */
export function retrievalWords(text: string): QueryWord[] {
  const words: QueryWord[] = [];
  const singles: QueryWord[] = [];
  /** 全是虚词时退回用它们 */
  const stopped: QueryWord[] = [];
  const seen = new Set<string>();
  const add = (list: QueryWord[], word: QueryWord) => {
    const key = word.terms.join(" ");
    if (!seen.has(key)) {
      seen.add(key);
      list.push(word);
    }
  };
  const other = (word: string) => {
    const lower = word.toLowerCase();
    add(RETRIEVAL_STOPWORDS.has(lower) ? stopped : words, { terms: [lower], prefix: false });
  };
  const segments = [...segmenter.segment(text.slice(0, RETRIEVAL_CHARS))];
  for (const [index, { segment, isWordLike }] of segments.entries()) {
    if (!isWordLike) {
      continue;
    }
    if (!CJK.test(segment)) {
      other(`${segment}${symbolSuffix(segments, index)}`);
      continue;
    }
    splitSegment(
      segment,
      (cjk) => {
        const chars = [...cjk];
        if (chars.length === 1) {
          add(singles, { terms: [cjk], prefix: false });
          return;
        }
        const terms = new Set<string>();
        bigrams(chars, terms);
        add(RETRIEVAL_STOPWORDS.has(cjk) ? stopped : words, { terms: [...terms], prefix: false });
      },
      other,
    );
  }
  const picked = words.length > 0 ? words : singles.length > 0 ? singles : stopped;
  return picked.slice(0, RETRIEVAL_MAX_WORDS);
}

/** 问答检索只看问题的前这么多字、最多这么多个词 */
const RETRIEVAL_CHARS = 1_000;
const RETRIEVAL_MAX_WORDS = 32;

/** 问句里常见、几乎每篇都有的词：问答检索不算它们 */
const RETRIEVAL_STOPWORDS = new Set([
  // 英文
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "am", "to", "of", "in", "on", "at", "for", "and", "or", "but",
  "how", "what", "why", "when", "where", "which", "who", "whom", "does", "do", "did", "can", "could", "should", "would",
  "will", "shall", "may", "might", "must", "i", "you", "he", "she", "it", "we", "they", "me", "my", "your", "our", "its",
  "this", "that", "these", "those", "with", "about", "from", "by", "as", "into", "than", "then", "so", "if", "not", "no",
  "yes", "please", "tell", "explain", "there", "here", "some", "any", "all", "more", "most", "use", "using", "used",
  // 中文：疑问、客套的词
  "什么", "怎么", "怎样", "怎么样", "如何", "为什么", "为何", "是否", "哪些", "哪个", "哪里", "可以", "能否", "能不能", "一个",
  "这个", "那个", "这些", "那些", "一下", "请问", "告诉", "介绍", "一些", "有没有", "有什么", "是什么", "的话", "我们",
  "你们", "他们", "它们", "以及", "还是", "或者", "如果", "就是", "还有", "其中", "之间", "进行",
]);
