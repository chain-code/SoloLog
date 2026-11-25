import { parentPort, type Worker, workerData } from "node:worker_threads";
import { errorMessage } from "../contract/errors.ts";
import type { DocLinks, DocRef, IndexStatus, SearchHit, TagCount } from "../contract/search.ts";
import { type IndexBatch, type IndexedChunk, type SearchIndex, type SearchOptions, SearchService } from "./service.ts";

type Method = Exclude<keyof SearchIndex, "close">;

interface Request {
  id: number;
  method: Method | "close";
  args: unknown[];
}

type Reply = { id: number; result?: unknown; error?: string } | { type: "progress"; status: IndexStatus };

export interface IndexWorkerData {
  dataDir: string;
  /** 写不写索引的缓存：MCP 不写（M-1），默认写 */
  writeCache?: boolean;
}

/** 线程出错、退出以后最多重开几次 */
const MAX_RESTARTS = 3;
/** 关闭时最多等线程收尾（写缓存：2950 篇约 6 秒）这么久，然后直接结束它 */
const CLOSE_TIMEOUT_MS = 20_000;

/**
 * 在 worker 线程里跑索引（docs/architecture.md 6.2 节）：收到调用交给 SearchService，结果、进度发回主线程。
 * 应用的主进程、MCP 都用它，建索引、载入缓存、搜索都不卡主线程（IPC、MCP 的协议）。
 */
export function serveIndexInWorker(): void {
  const port = parentPort;
  if (!port) {
    throw new Error("serveIndexInWorker 只能在 worker 线程里调用");
  }
  const { dataDir, writeCache = true } = workerData as IndexWorkerData;
  const service = new SearchService({
    dataDir,
    writeCache,
    onProgress: (status) => port.postMessage({ type: "progress", status } satisfies Reply),
  });
  port.on("message", (request: Request) => {
    const method = service[request.method] as (...args: unknown[]) => Promise<unknown>;
    method
      .apply(service, request.args)
      .then(
        (result) => port.postMessage({ id: request.id, result } satisfies Reply),
        (error: unknown) => port.postMessage({ id: request.id, error: errorMessage(error, "索引出错") } satisfies Reply),
      );
  });
}

/**
 * 主线程这边的 SearchIndex：调用转给 worker，按编号等回复；进度交给 onProgress。
 * 线程出错、退出了（不是关掉的）：手上的调用报错，重开一个线程、重新打开刚才的仓库，最多 MAX_RESTARTS 次；
 * 再不行就推一个带原因的状态（界面显示「建立索引时出错」），之后的调用直接报错，不会一直等。
 */
export class WorkerIndex implements SearchIndex {
  readonly #create: () => Worker;
  readonly #onProgress: (status: IndexStatus) => void;
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #worker: Worker;
  #next = 1;
  #status: IndexStatus = { ready: false, done: 0, total: 0 };
  #failure: Error | null = null;
  #restarts = 0;
  #closing = false;
  /** 打开着的仓库：重开线程以后重新打开它 */
  #vaultRoot: string | null = null;

  constructor(create: () => Worker, onProgress: (status: IndexStatus) => void = () => undefined) {
    this.#create = create;
    this.#onProgress = onProgress;
    this.#worker = this.#start();
  }

  #setStatus(status: IndexStatus): void {
    this.#status = status;
    this.#onProgress({ ...status });
  }

  #start(): Worker {
    const worker = this.#create();
    worker.on("message", (reply: Reply) => {
      if (worker !== this.#worker) {
        return;
      }
      if ("type" in reply) {
        this.#setStatus(reply.status);
        return;
      }
      const pending = this.#pending.get(reply.id);
      this.#pending.delete(reply.id);
      if (reply.error !== undefined) {
        pending?.reject(new Error(reply.error));
      } else {
        pending?.resolve(reply.result);
      }
    });
    worker.on("error", (error) => this.#lost(worker, error instanceof Error ? error : new Error(String(error))));
    worker.on("exit", (code) => this.#lost(worker, new Error(`索引线程退出了（${code}）`)));
    return worker;
  }

  #lost(worker: Worker, error: Error): void {
    // 出错时先后来 error、exit 两个事件；换了新线程以后，旧线程的事件不管
    if (worker !== this.#worker) {
      return;
    }
    this.#pending.forEach((pending) => pending.reject(error));
    this.#pending.clear();
    if (this.#closing) {
      return;
    }
    if (this.#restarts < MAX_RESTARTS) {
      this.#restarts += 1;
      this.#worker = this.#start();
      if (this.#vaultRoot !== null) {
        void this.open(this.#vaultRoot).catch(() => undefined);
      }
      return;
    }
    this.#failure ??= error;
    this.#setStatus({ ...this.#status, ready: true, error: `${error.message}，重启应用后再试` });
  }

  #call<T>(method: Request["method"], ...args: unknown[]): Promise<T> {
    if (this.#failure) {
      return Promise.reject(this.#failure);
    }
    const id = this.#next;
    this.#next += 1;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.#worker.postMessage({ id, method, args } satisfies Request);
    });
  }

  open(vaultRoot: string): Promise<void> {
    this.#vaultRoot = vaultRoot;
    return this.#call("open", vaultRoot);
  }

  update(batch: IndexBatch): Promise<void> {
    return this.#call("update", batch);
  }

  search(query: string, limit?: number, options?: SearchOptions): Promise<SearchHit[]> {
    return this.#call("search", query, limit, options);
  }

  retrieve(query: string, limit?: number): Promise<Array<IndexedChunk & { score: number }>> {
    return this.#call("retrieve", query, limit);
  }

  chunks(ids: string[]): Promise<IndexedChunk[]> {
    return this.#call("chunks", ids);
  }

  quickOpen(query: string, limit?: number): Promise<DocRef[]> {
    return this.#call("quickOpen", query, limit);
  }

  refs(paths: string[]): Promise<DocRef[]> {
    return this.#call("refs", paths);
  }

  tags(options?: { excludePrivate?: boolean }): Promise<TagCount[]> {
    return this.#call("tags", options);
  }

  byTag(tag: string): Promise<DocRef[]> {
    return this.#call("byTag", tag);
  }

  links(docPath: string): Promise<DocLinks> {
    return this.#call("links", docPath);
  }

  async status(): Promise<IndexStatus> {
    return { ...this.#status };
  }

  /** 等线程收尾（还在建的停下；有没写的改动就写缓存），最多 CLOSE_TIMEOUT_MS，再结束它。之后的调用直接报错 */
  async close(): Promise<void> {
    this.#closing = true;
    const worker = this.#worker;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      this.#call("close").catch(() => undefined),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    this.#failure ??= new Error("索引已经关了");
    await worker.terminate();
  }
}
