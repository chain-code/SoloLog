import { promises as fs } from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { isPlainObject } from "../util/text.ts";

/** 一个片段的向量记录（S-7、A-8，docs/architecture.md 6.4 节）。片段 ID、哈希来自 chunk.ts */
export interface VectorEntry {
  /** <文章路径>#<序号> */
  id: string;
  /** 相对 docs/ 的文章路径 */
  path: string;
  /** 送去生成的文字（文章标题、小节标题加正文）的哈希：变了就要重新生成 */
  hash: string;
  private: boolean;
}

export interface VectorHit {
  entry: VectorEntry;
  /** 和查询向量的余弦相似度（都归一化了，就是点积） */
  score: number;
}

/** 现在的片段（按文章切出来的）：和存着的比，得出要生成的、要删掉的 */
export interface CurrentChunk {
  id: string;
  hash: string;
  private: boolean;
}

export interface VectorPlan {
  /** 新的、内容变了的片段 ID：要送去生成 */
  missing: string[];
  /** 文章删了、片段没了、内容变了的旧记录，以及不读私有时的私有片段：要删掉 */
  stale: string[];
  /** 内容没变、只是私有标记变了的记录数：已经改好了，要写盘 */
  relabeled: number;
}

interface IndexFile {
  version: number;
  model: string;
  dims: number;
  /** vectors.f32 全部字节的 sha256：两个文件是同一次写的（中途断了的话对不上，当作没有） */
  vectorsHash: string;
  entries: VectorEntry[];
}

const FORMAT_VERSION = 2;
const INDEX_FILE = "chunks.json";
const VECTORS_FILE = "vectors.f32";

function isEntry(value: unknown): value is VectorEntry {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    typeof value.path === "string" &&
    typeof value.hash === "string" &&
    typeof value.private === "boolean"
  );
}

/** 归一化成单位长度（Voyage 给的本来就是，这里再保证一次）；全零的原样返回 */
function normalized(vector: ArrayLike<number>): Float32Array {
  const result = Float32Array.from(vector);
  let sum = 0;
  for (const value of result) {
    sum += value * value;
  }
  const norm = Math.sqrt(sum);
  if (norm > 0) {
    for (let index = 0; index < result.length; index += 1) {
      result[index] = (result[index] ?? 0) / norm;
    }
  }
  return result;
}

/**
 * 向量的存储与相似度（S-7、A-8，docs/architecture.md 6.4 节）：每个仓库一个目录，
 * chunks.json 记片段的 ID、路径、哈希、是否私有和模型、维数，vectors.f32 是按同样顺序排的连续 float32。
 * 全部载入内存，查询时和每个片段算点积：几万个片段以内够快，不用向量数据库。
 */
export class VectorStore {
  #dir: string | null = null;
  #model = "";
  #dims = 0;
  #entries: VectorEntry[] = [];
  #vectors: Float32Array[] = [];
  #byId = new Map<string, number>();

  /** 打开一个仓库的向量目录；文件不在、坏了、对不上时当作没有（要重新生成） */
  async open(dir: string): Promise<void> {
    this.#dir = dir;
    this.#reset();
    let index: IndexFile;
    let bytes: Buffer;
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(path.join(dir, INDEX_FILE), "utf8"));
      bytes = await fs.readFile(path.join(dir, VECTORS_FILE));
      if (
        !isPlainObject(parsed) ||
        parsed.version !== FORMAT_VERSION ||
        typeof parsed.model !== "string" ||
        typeof parsed.dims !== "number" ||
        !Number.isInteger(parsed.dims) ||
        parsed.dims <= 0 ||
        typeof parsed.vectorsHash !== "string" ||
        !Array.isArray(parsed.entries) ||
        !parsed.entries.every(isEntry)
      ) {
        return;
      }
      index = parsed as unknown as IndexFile;
    } catch {
      return;
    }
    // 先写向量、再写记录：写完向量就断了的话，记录还是上一次的，长度可能一样、顺序却对不上——按哈希核对
    if (bytes.byteLength !== index.entries.length * index.dims * 4 || sha256Hex(bytes) !== index.vectorsHash) {
      return;
    }
    // 拷一份对齐的：Buffer 可能和别的数据共用底层内存、起点不在 4 的倍数上
    const all = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    this.#model = index.model;
    this.#dims = index.dims;
    index.entries.forEach((entry, row) => {
      this.#entries.push(entry);
      this.#vectors.push(all.subarray(row * index.dims, (row + 1) * index.dims));
      this.#byId.set(entry.id, row);
    });
  }

  #reset(): void {
    this.#model = "";
    this.#dims = 0;
    this.#entries = [];
    this.#vectors = [];
    this.#byId = new Map();
  }

  /** 有向量的文章（后台核对全部时只给它们补：从没生成过的留给「生成向量」任务） */
  paths(): Set<string> {
    return new Set(this.#entries.map((entry) => entry.path));
  }

  /** 生成过没有：模型、维数、片段数；一条都没有时是 null */
  info(): { model: string; dims: number; count: number } | null {
    return this.#entries.length > 0 ? { model: this.#model, dims: this.#dims, count: this.#entries.length } : null;
  }

  /**
   * 和现在的片段比：哪些要生成、哪些要删（A-8 的增量）；excludePrivate 时私有片段不生成、已有的删掉（A-9）。
   * paths 给了时只核对这几篇（文章保存、被外部改动后在后台补，current 只是这几篇的片段）；不给就是全部。
   */
  plan(current: CurrentChunk[], options: { excludePrivate: boolean; paths?: ReadonlySet<string> }): VectorPlan {
    let relabeled = 0;
    const wanted = new Map(current.filter((chunk) => !(options.excludePrivate && chunk.private)).map((chunk) => [chunk.id, chunk]));
    const stale = this.#entries
      .filter((entry) => {
        if (options.paths && !options.paths.has(entry.path)) {
          return false;
        }
        const chunk = wanted.get(entry.id);
        return !chunk || chunk.hash !== entry.hash;
      })
      .map((entry) => entry.id);
    const missing = [...wanted.values()]
      .filter((chunk) => {
        const row = this.#byId.get(chunk.id);
        return row === undefined || this.#entries[row]?.hash !== chunk.hash;
      })
      .map((chunk) => chunk.id);
    // 私有标记变了、内容没变：只改记录，不用重新生成
    for (const entry of this.#entries) {
      const chunk = wanted.get(entry.id);
      if (chunk && chunk.hash === entry.hash && entry.private !== chunk.private) {
        entry.private = chunk.private;
        relabeled += 1;
      }
    }
    return { missing, stale, relabeled };
  }

  /**
   * 内容（哈希）一样的已有向量（A-8）：目录改名、文章移动以后片段的 ID 变了、内容没变，直接拿来用，不用重新生成。
   * 模型和现在的不一样时不给（换了模型要全部重新生成）
   */
  vectorsWithHashes(model: string, hashes: Iterable<string>): Map<string, Float32Array> {
    const found = new Map<string, Float32Array>();
    if (model !== this.#model) {
      return found;
    }
    const wanted = new Set(hashes);
    this.#entries.forEach((entry, row) => {
      const vector = this.#vectors[row];
      if (vector && wanted.has(entry.hash) && !found.has(entry.hash)) {
        found.set(entry.hash, Float32Array.from(vector));
      }
    });
    return found;
  }

  /** 放进一批生成好的向量（同一个 ID 的旧记录换掉）。模型、维数和已有的不一样时报错：要先 clear（A-8：换模型全部重新生成） */
  upsert(model: string, items: Array<{ entry: VectorEntry; vector: ArrayLike<number> }>): void {
    for (const { entry, vector } of items) {
      if (this.#entries.length === 0) {
        this.#model = model;
        this.#dims = vector.length;
      }
      if (model !== this.#model) {
        throw new Error(`向量模型不一致：已有的是 ${this.#model}，这次是 ${model}`);
      }
      if (vector.length !== this.#dims || vector.length === 0) {
        throw new Error(`向量的维数不一致：已有的是 ${this.#dims}，这次是 ${vector.length}`);
      }
      const row = this.#byId.get(entry.id);
      if (row === undefined) {
        this.#byId.set(entry.id, this.#entries.length);
        this.#entries.push({ ...entry });
        this.#vectors.push(normalized(vector));
      } else {
        this.#entries[row] = { ...entry };
        this.#vectors[row] = normalized(vector);
      }
    }
  }

  remove(ids: readonly string[]): void {
    if (ids.length === 0) {
      return;
    }
    const gone = new Set(ids);
    const entries: VectorEntry[] = [];
    const vectors: Float32Array[] = [];
    this.#entries.forEach((entry, row) => {
      const vector = this.#vectors[row];
      if (!gone.has(entry.id) && vector) {
        entries.push(entry);
        vectors.push(vector);
      }
    });
    this.#entries = entries;
    this.#vectors = vectors;
    this.#byId = new Map(entries.map((entry, row) => [entry.id, row]));
    if (entries.length === 0) {
      this.#model = "";
      this.#dims = 0;
    }
  }

  /** 全部清掉（换了向量模型，A-8），连文件一起删 */
  async clear(): Promise<void> {
    this.#reset();
    if (this.#dir) {
      await fs.rm(path.join(this.#dir, INDEX_FILE), { force: true });
      await fs.rm(path.join(this.#dir, VECTORS_FILE), { force: true });
    }
  }

  /** 写盘：先写向量，再写记录，记录里带向量文件的哈希（载入时核对，中途断了就当作没有） */
  async save(): Promise<void> {
    if (!this.#dir) {
      return;
    }
    if (this.#entries.length === 0) {
      await this.clear();
      return;
    }
    const all = new Float32Array(this.#entries.length * this.#dims);
    this.#vectors.forEach((vector, row) => all.set(vector, row * this.#dims));
    const bytes = new Uint8Array(all.buffer);
    await writeFileAtomic(path.join(this.#dir, VECTORS_FILE), bytes);
    const index: IndexFile = { version: FORMAT_VERSION, model: this.#model, dims: this.#dims, vectorsHash: sha256Hex(bytes), entries: this.#entries };
    await writeFileAtomic(path.join(this.#dir, INDEX_FILE), JSON.stringify(index));
  }

  /** 和查询向量最像的前 limit 个片段（S-7）；filter 返回假的跳过（不读私有时滤掉私有片段，A-9） */
  search(query: ArrayLike<number>, limit: number, filter?: (entry: VectorEntry) => boolean): VectorHit[] {
    if (query.length !== this.#dims || this.#entries.length === 0) {
      return [];
    }
    const unit = normalized(query);
    const hits: VectorHit[] = [];
    this.#entries.forEach((entry, row) => {
      const vector = this.#vectors[row];
      if (!vector || (filter && !filter(entry))) {
        return;
      }
      let score = 0;
      for (let index = 0; index < unit.length; index += 1) {
        score += (unit[index] ?? 0) * (vector[index] ?? 0);
      }
      hits.push({ entry, score });
    });
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
