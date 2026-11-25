import { promises as fs } from "node:fs";
import path from "node:path";
import MiniSearch, { type SearchResult } from "minisearch";
import pLimit from "p-limit";
import type { DocLinks, DocRef, IndexStatus, SearchHit, SearchSection, TagCount } from "../contract/search.ts";
import { silentLogger, type Logger } from "../logger.ts";
import { vaultId } from "../settings/state.ts";
import { writeFileAtomic } from "../util/fsx.ts";
import { versionOf } from "../util/hash.ts";
import { isPlainObject, stripMarkdownExtension } from "../util/text.ts";
import { asText, isTrue, parseFrontMatterInner } from "../vault/frontMatter.ts";
import { splitFile } from "../vault/frontMatterEdit.ts";
import { isInsideRoot } from "../vault/paths.ts";
import { tagsOf } from "../vault/tree.ts";
import { isIgnoredPath } from "../vault/watcher.ts";
import { analyzeDoc, type Chunk } from "./chunk.ts";
import { type QueryWord, queryWords, retrievalWords, tokenize, tokenizeQuery } from "./tokenize.ts";

/** 缓存的格式；切词、切片段的规则变了就加一，旧缓存作废重建 */
const CACHE_VERSION = 5;
const READ_CONCURRENCY = 16;
/**
 * 有改动以后，这么久没有新的改动、也没人搜索，才写缓存：写的时候整个索引要序列化，worker 卡一阵（295 篇约 0.6 秒，
 * 2950 篇约 4 秒，M4 核查量的），不能落在有人搜索的时候。没来得及写（崩溃、强行退出）也不要紧，下次打开时按修改时间补上。
 */
const IDLE_SAVE_MS = 120_000;
/**
 * 打开仓库时重建了（第一次、或者改了很多）：空闲这么久就写，不等两分钟。缓存只在关闭时写的话，退出时没写完
 * （3000 篇要 6 秒）、线程崩了重开，下次都要从头建（3000 篇要一分多钟，M4 复核提醒的）
 */
const IDLE_SAVE_AFTER_OPEN_MS = 10_000;
/** 一篇文章最多列几个命中的小节 */
const SECTIONS_PER_HIT = 3;

/** 一批外部改动（路径相对 docs/；首页是 ""，不在搜索范围里） */
export interface IndexBatch {
  changed: string[];
  removed: string[];
  bulk: boolean;
}

export interface SearchOptions {
  dir?: string;
}

/** 一个片段的原文和位置（问答的检索、语义搜索用：A-2、S-7） */
export interface IndexedChunk {
  /** <文章路径>#<序号>，和 chunk.ts、向量的一样 */
  id: string;
  path: string;
  docTitle: string;
  heading: string;
  headingNo: number;
  text: string;
  private: boolean;
}

/**
 * 搜索、标签、链接（S-1～S-4，docs/architecture.md 6.2、6.3 节）。应用里跑在 worker 线程（worker.ts），
 * MCP、测试在进程内直接用 SearchService；两者都实现这个接口。
 */
export interface SearchIndex {
  /** 打开一个内容仓库：先载入缓存，再按文件的变化补上。建好之前搜索、标签、链接都是空的 */
  open(vaultRoot: string): Promise<void>;
  update(batch: IndexBatch): Promise<void>;
  /** dir：只要这个目录（相对 docs/，真实的大小写）下的文章，在排序、截断之前筛（外部工具的 search_notes，M-2） */
  search(query: string, limit?: number, options?: SearchOptions): Promise<SearchHit[]>;
  /** 问答的全文检索（A-2，6.5 节）：按片段排，带原文；问句里的词不要求都命中 */
  retrieve(query: string, limit?: number): Promise<Array<IndexedChunk & { score: number }>>;
  /** 按 ID 取片段（语义搜索按向量找到的，S-7）；已经不在的跳过 */
  chunks(ids: string[]): Promise<IndexedChunk[]>;
  quickOpen(query: string, limit?: number): Promise<DocRef[]>;
  refs(paths: string[]): Promise<DocRef[]>;
  /** excludePrivate：只数非私有文章的标签（A-9：整理建议交给模型的已有标签） */
  tags(options?: { excludePrivate?: boolean }): Promise<TagCount[]>;
  byTag(tag: string): Promise<DocRef[]>;
  links(docPath: string): Promise<DocLinks>;
  status(): Promise<IndexStatus>;
  close(): Promise<void>;
}

interface DocRecord {
  path: string;
  title: string;
  private: boolean;
  tags: string[];
  links: string[];
  mtimeMs: number;
  size: number;
  version: string;
  chunks: number;
}

interface ChunkFields {
  id: string;
  path: string;
  docTitle: string;
  heading: string;
  headingNo: number;
  text: string;
}

interface QuickFields {
  id: string;
  title: string;
  where: string;
}

interface CacheFile {
  version: number;
  vaultRoot: string;
  docs: DocRecord[];
  texts: Array<[string, string]>;
  fulltext: unknown;
  quick: unknown;
}

type ChunkResult = SearchResult & { path: string; heading: string; headingNo: number };

const FULLTEXT_OPTIONS = {
  idField: "id",
  fields: ["docTitle", "heading", "text"],
  storeFields: ["path", "heading", "headingNo"],
  tokenize: (text: string) => tokenize(text),
  processTerm: (term: string) => term,
  searchOptions: {
    // search() 一个词一个词地搜，传进来的已经是切好的词，用空格隔开
    tokenize: (text: string) => text.split(" ").filter(Boolean),
    processTerm: (term: string) => term,
    boost: { docTitle: 3, heading: 2 },
    combineWith: "AND" as const,
  },
};

const QUICK_OPTIONS = {
  idField: "id",
  fields: ["title", "where"],
  tokenize: (text: string) => tokenize(text),
  processTerm: (term: string) => term,
  searchOptions: {
    tokenize: (text: string) => tokenizeQuery(text),
    processTerm: (term: string) => term,
    boost: { title: 2 },
    combineWith: "AND" as const,
    prefix: true,
    // 英文长词允许打错一两个字母；中文不做模糊
    fuzzy: (term: string) => (/^[a-z0-9]{5,}$/.test(term) ? 0.2 : false),
  },
};

/** 文章路径 → 显示用的「所在目录」：路径里的文件夹名 */
function folderOf(docPath: string): string {
  return path.posix.dirname(docPath).replace(/^\.$/, "");
}

/** 快速打开（S-2）按路径匹配的部分：各级文件夹名和文件名（目录页不算文件名） */
function whereOf(docPath: string): string {
  const name = path.posix.basename(docPath);
  return [...folderOf(docPath).split("/"), name === "_index.md" ? "" : stripMarkdownExtension(name)].filter(Boolean).join(" ");
}

function titleOf(docPath: string, fields: Record<string, unknown>): string {
  const title = asText(fields.title);
  if (title) {
    return title;
  }
  if (path.posix.basename(docPath) === "_index.md") {
    return path.posix.basename(folderOf(docPath)) || "docs";
  }
  return stripMarkdownExtension(path.posix.basename(docPath));
}

/** 这个片段里，这个词的每一部分都是在文章标题里命中的（最后一部分按前缀时，标题里的词以它开头也算） */
function titleMatches(result: ChunkResult, word: QueryWord): boolean {
  const inTitle = Object.entries(result.match)
    .filter(([, fields]) => fields.includes("docTitle"))
    .map(([term]) => term);
  return word.terms.every((query) => inTitle.some((term) => term === query || (word.prefix && term.startsWith(query))));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 摘要里怎么找一个词：英文、数字的词两边不能是字母、数字（「go」不算 algorithm 里的那段）；中文按原样 */
function termPattern(term: string): string {
  const escaped = escapeRegExp(term);
  return /^[\p{ASCII}]+$/u.test(term) && /[a-z0-9]/i.test(term) ? `(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])` : escaped;
}

/** 下标落在一个 emoji 这类代理对的中间时挪开，切出来的摘要两头不会剩半个字符 */
function codePointBoundary(text: string, index: number, forward: boolean): number {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff ? index + (forward ? 1 : -1) : index;
}

/**
 * 命中处的一段上下文和关键字的位置（S-1）：在原文上不分大小写地找（转小写会改变长度，位置会错开），
 * 从第一个命中处往前留一点，按完整的字符切。
 */
export function makeSnippet(text: string, terms: string[], before = 30, length = 120): Omit<SearchSection, "heading" | "headingNo"> {
  const flat = text.replace(/\s+/g, " ").trim();
  const patterns = [...new Set(terms.filter(Boolean))].sort((a, b) => b.length - a.length).map(termPattern);
  const pattern = patterns.length > 0 ? new RegExp(patterns.join("|"), "giu") : null;
  const first = pattern ? flat.search(pattern) : -1;
  const start = first <= before ? 0 : codePointBoundary(flat, first - before, false);
  const end = Math.min(flat.length, codePointBoundary(flat, start + length, true));
  const snippet = `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
  // 每个词分开找：两两组合的词互相重叠（拜占、占庭、庭容、容错），放进一个正则里会跳过重叠的那些
  const ranges: Array<[number, number]> = [];
  for (const termRegex of patterns.map((source) => new RegExp(source, "giu"))) {
    for (const match of snippet.matchAll(termRegex)) {
      if (match[0].length > 0) {
        ranges.push([match.index, match.index + match[0].length]);
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([...range]);
    }
  }
  return { snippet, ranges: merged };
}

/**
 * 进程内的索引（docs/architecture.md 6.2 节）：MiniSearch，以片段为单位；每篇文章记下修改时间、大小、版本号，
 * 打开仓库时按它们只重建变了的文件；缓存写在 <数据目录>/vaults/<仓库 ID>/fulltext.json。
 */
export class SearchService implements SearchIndex {
  readonly #dataDir: string;
  readonly #logger: Logger;
  readonly #onProgress: (status: IndexStatus) => void;
  readonly #writeCache: boolean;
  #vaultRoot = "";
  /** docs/ 的真实路径：文件的真实位置要在它里面才进索引 */
  #docsReal = "";
  #cacheFile = "";
  #fulltext = new MiniSearch<ChunkFields>(FULLTEXT_OPTIONS);
  #quick = new MiniSearch<QuickFields>(QUICK_OPTIONS);
  #docs = new Map<string, DocRecord>();
  #texts = new Map<string, string>();
  #status: IndexStatus = { ready: false, done: 0, total: 0 };
  #queue: Promise<unknown> = Promise.resolve();
  #saveTimer: NodeJS.Timeout | undefined;
  /** 等着写缓存的那次要空闲多久（推迟时照这个算） */
  #saveDelay = IDLE_SAVE_MS;
  /** 索引的内容改过几次：增量更新前后一样就不用通知界面重读 */
  #changes = 0;
  /** 有没有还没写进缓存的改动：没有就不写 */
  #dirty = false;
  /** 第几次打开仓库：又打开了别的（或者关了）时，还在建的那次停下，它的进度、结果都不要了 */
  #generation = 0;

  /** writeCache 为假时只读缓存不写（MCP，docs/architecture.md 6.2 节） */
  constructor(options: { dataDir: string; logger?: Logger; onProgress?: (status: IndexStatus) => void; writeCache?: boolean }) {
    this.#dataDir = options.dataDir;
    this.#logger = options.logger ?? silentLogger;
    this.#onProgress = options.onProgress ?? (() => undefined);
    this.#writeCache = options.writeCache ?? true;
  }

  /** 改索引的操作一个接一个来 */
  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #reset(): void {
    this.#fulltext = new MiniSearch<ChunkFields>(FULLTEXT_OPTIONS);
    this.#quick = new MiniSearch<QuickFields>(QUICK_OPTIONS);
    this.#docs.clear();
    this.#texts.clear();
    this.#dirty = false;
  }

  #setStatus(status: IndexStatus): void {
    this.#status = status;
    this.#onProgress({ ...status });
  }

  /** 建好了，而且建的是现在这个仓库 */
  #usable(): boolean {
    return this.#status.ready && this.#vaultRoot !== "";
  }

  open(vaultRoot: string): Promise<void> {
    const generation = ++this.#generation;
    clearTimeout(this.#saveTimer);
    // 马上告诉界面「还没建好」：换仓库时旧仓库的结果不再显示；在建的旧仓库看到代号变了就停下，不用等它建完
    this.#setStatus({ ready: false, done: 0, total: 0 });
    return this.#serial(async () => {
      if (generation !== this.#generation) {
        return;
      }
      this.#reset();
      this.#vaultRoot = vaultRoot;
      this.#docsReal = await fs.realpath(path.join(vaultRoot, "docs")).catch(() => path.join(vaultRoot, "docs"));
      this.#cacheFile = path.join(this.#dataDir, "vaults", await vaultId(vaultRoot), "fulltext.json");
      try {
        await this.#loadCache();
        if (generation !== this.#generation) {
          return;
        }
        await this.#sync(generation, true);
        if (generation !== this.#generation) {
          return;
        }
        this.#setStatus({ ...this.#status, ready: true });
        this.#scheduleSave(IDLE_SAVE_AFTER_OPEN_MS);
      } catch (error) {
        this.#logger.warn("建立全文索引失败", error);
        if (generation === this.#generation) {
          this.#setStatus({ ...this.#status, ready: true, error: error instanceof Error ? error.message : String(error) });
        }
      }
    });
  }

  async update(batch: IndexBatch): Promise<void> {
    if (!this.#vaultRoot) {
      return;
    }
    const generation = this.#generation;
    await this.#serial(async () => {
      if (generation !== this.#generation || !this.#status.ready) {
        return;
      }
      const before = this.#changes;
      if (batch.bulk) {
        await this.#sync(generation, false);
      } else {
        for (const docPath of [...batch.changed, ...batch.removed]) {
          if (docPath && docPath.toLowerCase().endsWith(".md")) {
            await this.#refresh(docPath, generation);
            // 只改了大小写的重命名（A.md → a.md）：Windows 上监听只报新名字，旧名字那条也核对一遍（它过不了大小写的核对，会被删掉）
            for (const other of [...this.#docs.keys()]) {
              if (other !== docPath && other.toLowerCase() === docPath.toLowerCase()) {
                await this.#refresh(other, generation);
              }
            }
          }
        }
      }
      if (generation !== this.#generation) {
        return;
      }
      if (this.#dirty) {
        this.#scheduleSave();
      }
      if (this.#changes !== before) {
        // 推一次状态：界面的搜索结果、标签、链接跟着重读
        this.#setStatus({ ...this.#status });
      }
    });
  }

  /**
   * 全文搜索（S-1）：查询里的每个词各搜一次（词内的组合要在同一个片段里），再按文章合并：每个词都命中的文章才算，
   * 不同的词可以在不同的小节里。标题命中全部词的排前面，其次按得分（每个词取最好的片段，加起来）。
   * 先排好、截到 limit 条，再做摘要（命中很多时给每篇都做摘要太慢）。
   */
  async search(query: string, limit = 20, options: SearchOptions = {}): Promise<SearchHit[]> {
    this.#touch();
    const words = queryWords(query);
    if (words.length === 0 || !this.#usable()) {
      return [];
    }
    const perWord = words.map((word) => {
      const results = this.#fulltext.search(word.terms.join(" "), {
        prefix: word.prefix ? (_term: string, index: number, terms: string[]) => index === terms.length - 1 : false,
      }) as ChunkResult[];
      const byDoc = new Map<string, ChunkResult[]>();
      for (const result of results) {
        const list = byDoc.get(result.path) ?? [];
        list.push(result);
        byDoc.set(result.path, list);
      }
      return byDoc;
    });
    const [first, ...rest] = perWord;
    const dirPrefix = options.dir ? `${options.dir.replace(/\/+$/, "")}/` : "";
    const ranked = [...(first?.keys() ?? [])]
      .filter((docPath) => (!dirPrefix || docPath.startsWith(dirPrefix)) && rest.every((byDoc) => byDoc.has(docPath)))
      .flatMap((docPath) => {
        const record = this.#docs.get(docPath);
        if (!record) {
          return [];
        }
        const lists = perWord.map((byDoc) => byDoc.get(docPath) ?? []);
        return [
          {
            record,
            lists,
            score: lists.reduce((sum, list) => sum + Math.max(...list.map((result) => result.score)), 0),
            titleHit: lists.every((list, index) => {
              const word = words[index];
              return word !== undefined && list.some((result) => titleMatches(result, word));
            }),
          },
        ];
      })
      .sort((a, b) => Number(b.titleHit) - Number(a.titleHit) || b.score - a.score)
      .slice(0, limit);
    return ranked.map(({ record, lists, score, titleHit }) => {
      // 命中的片段：同一个片段可能命中好几个词，合起来；命中的词多的、得分高的在前
      const chunks = new Map<string, { result: ChunkResult; words: number; score: number; terms: Set<string> }>();
      for (const list of lists) {
        for (const result of list) {
          const id = String(result.id);
          const entry = chunks.get(id) ?? { result, words: 0, score: 0, terms: new Set<string>() };
          entry.words += 1;
          entry.score += result.score;
          result.terms.forEach((term) => entry.terms.add(term));
          chunks.set(id, entry);
        }
      }
      const sections = [...chunks.values()]
        .sort((a, b) => b.words - a.words || b.score - a.score)
        .slice(0, SECTIONS_PER_HIT)
        .map(({ result, terms }) => ({
          heading: result.heading,
          headingNo: result.headingNo,
          ...makeSnippet(this.#texts.get(String(result.id)) ?? "", [...terms]),
        }));
      return { path: record.path, title: record.title, private: record.private, titleHit, score, sections };
    });
  }

  /**
   * 问答的全文检索（A-2，docs/architecture.md 6.5 节）：问句是一整句话，切出来的词（「共识」「算法」「怎么」）
   * 不可能都命中，所以每个词各搜一次，片段按命中的词数、再按得分排，只命中一部分词的也要。切词见 retrievalWords。
   */
  async retrieve(query: string, limit = 20): Promise<Array<IndexedChunk & { score: number }>> {
    this.#touch();
    const words = retrievalWords(query);
    if (words.length === 0 || !this.#usable()) {
      return [];
    }
    const chunks = new Map<string, { words: number; score: number }>();
    for (const word of words) {
      const results = this.#fulltext.search(word.terms.join(" ")) as ChunkResult[];
      for (const result of results) {
        const id = String(result.id);
        const entry = chunks.get(id) ?? { words: 0, score: 0 };
        entry.words += 1;
        entry.score += result.score;
        chunks.set(id, entry);
      }
    }
    return [...chunks.entries()]
      .sort(([, a], [, b]) => b.words - a.words || b.score - a.score)
      .slice(0, limit)
      .flatMap(([id, { score }]) => {
        const chunk = this.#chunkOf(id);
        return chunk ? [{ ...chunk, score }] : [];
      });
  }

  async chunks(ids: string[]): Promise<IndexedChunk[]> {
    if (!this.#usable()) {
      return [];
    }
    return ids.flatMap((id) => {
      const chunk = this.#chunkOf(id);
      return chunk ? [chunk] : [];
    });
  }

  #chunkOf(id: string): IndexedChunk | null {
    const fields = this.#fulltext.getStoredFields(id) as Partial<ChunkFields> | undefined;
    const text = this.#texts.get(id);
    const record = typeof fields?.path === "string" ? this.#docs.get(fields.path) : undefined;
    if (!fields || text === undefined || !record) {
      return null;
    }
    return {
      id,
      path: record.path,
      docTitle: record.title,
      heading: typeof fields.heading === "string" ? fields.heading : "",
      headingNo: typeof fields.headingNo === "number" ? fields.headingNo : 0,
      text,
      private: record.private,
    };
  }

  async quickOpen(query: string, limit = 20): Promise<DocRef[]> {
    this.#touch();
    if (tokenizeQuery(query).length === 0 || !this.#usable()) {
      return [];
    }
    return this.refs(
      this.#quick
        .search(query)
        .slice(0, limit)
        .map((result) => String(result.id)),
    );
  }

  async refs(paths: string[]): Promise<DocRef[]> {
    if (!this.#usable()) {
      return [];
    }
    return paths.flatMap((docPath) => {
      const record = this.#docs.get(docPath);
      return record ? [{ path: record.path, title: record.title, private: record.private }] : [];
    });
  }

  async tags(options: { excludePrivate?: boolean } = {}): Promise<TagCount[]> {
    this.#touch();
    if (!this.#usable()) {
      return [];
    }
    const counts = new Map<string, number>();
    for (const record of this.#docs.values()) {
      if (options.excludePrivate && record.private) {
        continue;
      }
      for (const tag of new Set(record.tags)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  }

  async byTag(tag: string): Promise<DocRef[]> {
    this.#touch();
    if (!this.#usable()) {
      return [];
    }
    return [...this.#docs.values()]
      .filter((record) => record.tags.includes(tag))
      .sort((a, b) => a.title.localeCompare(b.title, "zh"))
      .map((record) => ({ path: record.path, title: record.title, private: record.private }));
  }

  async links(docPath: string): Promise<DocLinks> {
    this.#touch();
    if (!this.#usable()) {
      return { incoming: [], outgoing: [] };
    }
    const record = this.#docs.get(docPath);
    const incoming = [...this.#docs.values()].filter((item) => item.path !== docPath && item.links.includes(docPath)).map((item) => item.path);
    return { incoming: await this.refs(incoming.sort()), outgoing: await this.refs(record?.links ?? []) };
  }

  async status(): Promise<IndexStatus> {
    return { ...this.#status };
  }

  /** 关闭：还在建的停下（退出不用等第一次建完）；建好了、有没写进缓存的改动就写 */
  async close(): Promise<void> {
    clearTimeout(this.#saveTimer);
    const ready = this.#status.ready;
    this.#generation += 1;
    await this.#serial(async () => {
      if (ready && this.#vaultRoot) {
        await this.#saveCache();
      }
    });
  }

  // ---- 内部 ----

  /** docs/ 下的全部 .md（. 开头的文件、目录不算，和目录树一样；不跟着链接走） */
  async #listFiles(): Promise<Map<string, { mtimeMs: number; size: number }>> {
    const docs = path.join(this.#vaultRoot, "docs");
    const entries = await fs.readdir(docs, { recursive: true, withFileTypes: true });
    const files = new Map<string, { mtimeMs: number; size: number }>();
    const limit = pLimit(READ_CONCURRENCY);
    await Promise.all(
      entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
        .map((entry) => path.relative(docs, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
        .filter((relative) => !relative.split("/").some((part) => isIgnoredPath(part)))
        .map((relative) =>
          limit(async () => {
            const info = await fs.stat(path.join(docs, ...relative.split("/"))).catch(() => null);
            if (info?.isFile()) {
              files.set(relative, { mtimeMs: info.mtimeMs, size: info.size });
            }
          }),
        ),
    );
    return files;
  }

  /**
   * 和磁盘上的文件对一遍：没了的删掉，新的、变了的重建（先比修改时间和大小，再比内容的版本号）。
   * report 为真时（打开仓库）推进度；又打开了别的仓库（代号变了）就停下。
   */
  async #sync(generation: number, report: boolean): Promise<void> {
    const files = await this.#listFiles();
    if (generation !== this.#generation) {
      return;
    }
    for (const docPath of [...this.#docs.keys()]) {
      if (!files.has(docPath)) {
        this.#remove(docPath);
      }
    }
    const pending = [...files].filter(([docPath, info]) => {
      const record = this.#docs.get(docPath);
      return !record || record.mtimeMs !== info.mtimeMs || record.size !== info.size;
    });
    let done = 0;
    if (report) {
      this.#setStatus({ ...this.#status, done, total: pending.length });
    }
    const limit = pLimit(READ_CONCURRENCY);
    let lastReport = Date.now();
    await Promise.all(
      pending.map(([docPath]) =>
        limit(async () => {
          if (generation !== this.#generation) {
            return;
          }
          await this.#refresh(docPath, generation);
          done += 1;
          if (report && generation === this.#generation && (done === pending.length || Date.now() - lastReport > 200)) {
            lastReport = Date.now();
            this.#setStatus({ ...this.#status, done, total: pending.length });
          }
        }),
      ),
    );
  }

  /**
   * 重读一篇文章：不在了就删掉；内容没变（只是修改时间变了）就不重建。不进索引的（按删除处理）：
   * 文件本身是链接的、真实位置不在 docs/ 里的（指到外面的目录链接，通用规则 4），
   * 只差大小写的旧名字（Windows、macOS 上把 A.md 改成 a.md 后，按 A.md 照样读得到）。
   */
  async #refresh(docPath: string, generation: number): Promise<void> {
    const file = path.join(this.#vaultRoot, "docs", ...docPath.split("/"));
    let bytes: Buffer;
    let info: { mtimeMs: number; size: number; link: boolean };
    let real: string;
    try {
      const [linkInfo, content, realPath] = await Promise.all([fs.lstat(file), fs.readFile(file), fs.realpath(file)]);
      bytes = content;
      real = realPath;
      info = { mtimeMs: linkInfo.mtimeMs, size: linkInfo.size, link: linkInfo.isSymbolicLink() };
    } catch {
      if (generation === this.#generation) {
        this.#remove(docPath);
      }
      return;
    }
    if (generation !== this.#generation) {
      return;
    }
    // 名字比较前统一成 NFC：macOS 上文件名可能是分解形式（假名的浊点、带声调的字母），只差这个不算改了名
    const sameName = path.basename(real).normalize("NFC") === path.basename(file).normalize("NFC");
    if (info.link || !isInsideRoot(this.#docsReal, real) || !sameName) {
      this.#remove(docPath);
      return;
    }
    const version = versionOf(bytes);
    const existing = this.#docs.get(docPath);
    if (existing && existing.version === version) {
      if (existing.mtimeMs !== info.mtimeMs || existing.size !== info.size) {
        existing.mtimeMs = info.mtimeMs;
        existing.size = info.size;
        // 只是修改时间变了：界面不用重读，缓存要记下新的，下次打开就不用再读这篇
        this.#dirty = true;
      }
      return;
    }
    this.#remove(docPath);
    const split = splitFile(bytes.toString("utf8"));
    const fields = parseFrontMatterInner(split.inner ?? "").fields;
    const record: DocRecord = {
      path: docPath,
      title: titleOf(docPath, fields),
      private: isTrue(fields.draft),
      tags: tagsOf(fields),
      links: [],
      mtimeMs: info.mtimeMs,
      size: info.size,
      version,
      chunks: 0,
    };
    const { chunks, links } = analyzeDoc({ path: docPath, title: record.title, body: split.body, private: record.private });
    record.links = links;
    record.chunks = chunks.length;
    this.#add(record, chunks);
  }

  #add(record: DocRecord, chunks: Chunk[]): void {
    this.#changes += 1;
    this.#dirty = true;
    this.#docs.set(record.path, record);
    this.#fulltext.addAll(
      chunks.map((chunk) => ({
        id: chunk.id,
        path: chunk.path,
        docTitle: chunk.docTitle,
        heading: chunk.heading,
        headingNo: chunk.headingNo,
        text: chunk.text,
      })),
    );
    chunks.forEach((chunk) => this.#texts.set(chunk.id, chunk.text));
    this.#quick.add({ id: record.path, title: record.title, where: whereOf(record.path) });
  }

  #remove(docPath: string): void {
    const record = this.#docs.get(docPath);
    if (!record) {
      return;
    }
    this.#changes += 1;
    this.#dirty = true;
    for (let index = 0; index < record.chunks; index += 1) {
      const id = `${docPath}#${index}`;
      if (this.#fulltext.has(id)) {
        this.#fulltext.discard(id);
      }
      this.#texts.delete(id);
    }
    if (this.#quick.has(docPath)) {
      this.#quick.discard(docPath);
    }
    this.#docs.delete(docPath);
  }

  async #loadCache(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(this.#cacheFile, "utf8"));
    } catch {
      return;
    }
    if (!isPlainObject(raw) || raw.version !== CACHE_VERSION || raw.vaultRoot !== this.#vaultRoot) {
      return;
    }
    try {
      const cache = raw as unknown as CacheFile;
      const fulltext = MiniSearch.loadJS<ChunkFields>(cache.fulltext as Parameters<typeof MiniSearch.loadJS>[0], FULLTEXT_OPTIONS);
      const quick = MiniSearch.loadJS<QuickFields>(cache.quick as Parameters<typeof MiniSearch.loadJS>[0], QUICK_OPTIONS);
      this.#fulltext = fulltext;
      this.#quick = quick;
      this.#docs = new Map(cache.docs.map((record) => [record.path, record]));
      this.#texts = new Map(cache.texts);
    } catch (error) {
      this.#logger.warn("全文索引的缓存读不了，重建", error);
      this.#reset();
    }
  }

  /** 有没写进缓存的改动时，空闲 delay 以后写（已经在等的，按短的那个算） */
  #scheduleSave(delay = IDLE_SAVE_MS): void {
    this.#saveDelay = this.#saveTimer ? Math.min(this.#saveDelay, delay) : delay;
    clearTimeout(this.#saveTimer);
    this.#saveTimer = undefined;
    if (!this.#dirty || !this.#writeCache) {
      return;
    }
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = undefined;
      void this.#serial(() => this.#saveCache());
    }, this.#saveDelay);
    this.#saveTimer.unref?.();
  }

  /** 有人在用（搜索、看标签、链接）：等着写的缓存再往后推（还是原来要等的那么久） */
  #touch(): void {
    if (this.#saveTimer) {
      this.#scheduleSave(this.#saveDelay);
    }
  }

  /** 写缓存；索引从上次写（或载入）以来没变过就不写 */
  async #saveCache(): Promise<void> {
    if (!this.#writeCache || !this.#cacheFile || !this.#dirty) {
      return;
    }
    const cache: CacheFile = {
      version: CACHE_VERSION,
      vaultRoot: this.#vaultRoot,
      docs: [...this.#docs.values()],
      texts: [...this.#texts],
      fulltext: this.#fulltext.toJSON(),
      quick: this.#quick.toJSON(),
    };
    try {
      await fs.mkdir(path.dirname(this.#cacheFile), { recursive: true });
      await writeFileAtomic(this.#cacheFile, JSON.stringify(cache));
      // 改索引的操作和写缓存排在同一个队列里，写的过程中不会有新的改动
      this.#dirty = false;
    } catch (error) {
      this.#logger.warn("写全文索引的缓存失败", error);
    }
  }
}
