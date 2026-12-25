import { promises as fs } from "node:fs";
import path from "node:path";
import { type FSWatcher, watch } from "chokidar";
import type { ManagedChange, SaveReceipt } from "../contract/vault.ts";
import { ManagedChanges, managedScope } from "./managedChanges.ts";
import type { Logger } from "../logger.ts";
import { isTempFile } from "../util/fsx.ts";
import { versionOf } from "../util/hash.ts";
import { reservedNames as managed } from "./format.ts";

/** 攒一批事件的时间（K-3：变化停下约 0.3 秒后处理一次） */
const SETTLE_MS = 300;
/** 一批里超过这么多路径（如 git pull）就当作整体变了 */
const BULK_LIMIT = 200;

/** 一批外部改动（docs/architecture.md 3.5 节）。路径相对 docs/，根目录的首页是 "" */
export interface VaultChangeBatch extends ManagedChange {
  changed: string[];
  removed: string[];
  /** 目录有变化或一次改了很多：整棵树都要重读 */
  bulk: boolean;
  /** 应用自己写的、删的（界面不用提示，索引要跟上） */
  own: { changed: string[]; removed: string[] };
}

/** 忽略的文件：. 开头的（含 .git）、原子写的临时文件 */
export function isIgnoredPath(file: string): boolean {
  const name = path.basename(file);
  return name.startsWith(".") || isTempFile(name);
}

function ignored(root: string, home: string, file: string) {
  const resolved = path.resolve(file);
  if (resolved === root || resolved === home || resolved === path.join(root, ".solobase")) return false;
  const first = path.relative(root, file).split(path.sep)[0];
  return (first !== "docs" && !managed.includes(first)) || isIgnoredPath(file);
}

/**
 * 监听知识库和待办、Skill 的独立区域。非文章区只发变更信号，绝不读二进制建索引。
 * 自己写的文件由 vault 记下「路径 → 哈希」，内容一样的事件跳过（只靠哈希，不靠时间窗口）。
 */
export class VaultWatcher {
  readonly #root: string;
  readonly #docs: string;
  readonly #home: string;
  readonly #onBatch: (batch: VaultChangeBatch) => void;
  readonly #logger: Logger;
  readonly #pending = new Set<string>();
  readonly #selfWrites = new Map<string, string>();
  readonly #selfRemovals = new Set<string>();
  #dirEvent = false;
  readonly #managed = new ManagedChanges();
  readonly #invalidate: (articles: boolean) => void;
  #ready = false;
  #failed = false;
  #timer: NodeJS.Timeout | undefined;
  #watcher: FSWatcher | null = null;

  get reliable() {
    return this.#ready && !this.#failed && !!this.#watcher;
  }

  noteSaved(receipt: SaveReceipt, edits: {key:string; after:string|null}[]) {
    if (this.reliable) this.#managed.note(receipt,edits);
  }

  constructor(vaultRoot: string, onBatch: (batch: VaultChangeBatch) => void, logger: Logger, invalidate: (articles:boolean) => void = () => {}) {
    this.#invalidate = invalidate;
    this.#root = path.resolve(vaultRoot);
    this.#docs = path.join(this.#root, "docs");
    this.#home = path.join(this.#root, "_index.md");
    this.#onBatch = onBatch;
    this.#logger = logger;
  }

  start(): void {
    if (this.#watcher) {
      return;
    }
    this.#watcher = watch(this.#root, {
      ignoreInitial: true,
      atomic: true,
      followSymlinks: false,
      ignored: (file: string) => ignored(this.#root, this.#home, file),
    });
    this.#watcher.on("ready", () => { this.#ready = true; });
    this.#watcher.on("all", (event, file) => {
      const key = path.relative(this.#root,file).split(path.sep).join("/");
      if (managed.includes(key.split("/")[0])) {
        const scope = managedScope(key);
        if (scope !== "inbox") this.#invalidate(scope === "both");
        this.#managed.add(key);
        this.#schedule();
        return;
      }
      this.#invalidate(true);
      if (event === "addDir" || event === "unlinkDir") {
        this.#dirEvent = true;
      }
      this.#pending.add(path.resolve(file));
      this.#schedule();
    });
    this.#watcher.on("error", error => {
      this.#failed = true;
      this.#invalidate(true);
      this.#logger.warn("文件监听出错", error);
    });
  }

  async close(): Promise<void> {
    clearTimeout(this.#timer);
    this.#pending.clear();
    const watcher = this.#watcher;
    this.#watcher = null;
    await watcher?.close();
  }

  /** vault 写了文件：记下它的哈希，随后的事件内容相同就跳过 */
  noteWrite(file: string, bytes: Uint8Array | string): void {
    this.#selfWrites.set(path.resolve(file), versionOf(bytes));
  }

  /** vault 删了或移走了文件：随后它的删除事件跳过 */
  noteRemoval(file: string): void {
    this.#selfRemovals.add(path.resolve(file));
  }

  /** 记下以后操作失败了（被占用、回收站拒绝）：收回记号，免得以后真正的外部改动被当成自己的跳过 */
  forget(file: string): void {
    const resolved = path.resolve(file);
    this.#selfWrites.delete(resolved);
    this.#selfRemovals.delete(resolved);
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.#flush();
    }, SETTLE_MS);
  }

  /** 绝对路径 → 相对 docs/ 的路径；首页是 ""；不在仓库里的返回 null */
  #relative(file: string): string | null {
    if (file === this.#home) {
      return "";
    }
    const relative = path.relative(this.#docs, file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return null;
    }
    return relative.split(path.sep).join("/");
  }

  async #flush(): Promise<void> {
    const managed = this.#managed.take(this.#root);
    const files = [...this.#pending];
    this.#pending.clear();
    const bulk = this.#dirEvent || files.length > BULK_LIMIT;
    this.#dirEvent = false;
    const changed: string[] = [];
    const removed: string[] = [];
    const own = { changed: [] as string[], removed: [] as string[] };
    for (const file of files) {
      const relative = this.#relative(file);
      if (relative === null) {
        continue;
      }
      let bytes: Buffer | null;
      try {
        const stat = await fs.stat(file);
        bytes = stat.isFile() ? await fs.readFile(file) : null;
      } catch {
        bytes = null;
      }
      if (bytes === null) {
        (this.#selfRemovals.delete(file) ? own.removed : removed).push(relative);
        continue;
      }
      const expected = this.#selfWrites.get(file);
      if (expected !== undefined) {
        this.#selfWrites.delete(file);
        if (expected === versionOf(bytes)) {
          own.changed.push(relative);
          continue;
        }
      }
      changed.push(relative);
    }
    const changes = await managed;
    if (changes.workspace || bulk || changed.length > 0 || removed.length > 0 || own.changed.length > 0 || own.removed.length > 0) {
      this.#onBatch({ changed, removed, bulk, own, ...changes });
    }
  }
}
