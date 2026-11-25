import { promises as fs } from "node:fs";
import path from "node:path";
import type { VaultState } from "../contract/vault.ts";
import { writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { isPlainObject } from "../util/text.ts";

/** 最近打开记这么多篇：快速打开只列现在还在的前 10 篇（S-2），删掉、移走的不占名额 */
const RECENT_LIMIT = 30;

/** 仓库 ID：内容仓库真实路径（Windows 上转小写）的 sha256 前 12 位（docs/architecture.md 2.1 节）。 */
export async function vaultId(vaultPath: string): Promise<string> {
  let real = path.resolve(vaultPath);
  try {
    real = await fs.realpath(real);
  } catch {
    // 仓库不存在时用原路径
  }
  if (process.platform === "win32") {
    real = real.toLowerCase();
  }
  return sha256Hex(real).slice(0, 12);
}

/** 每个仓库各自的状态：上次打开、最近打开（R-9、S-2），存在 <数据目录>/vaults/<仓库 ID>/state.json。 */
export class StateStore {
  readonly #dataDir: string;
  /** 每个仓库的写入排队：连着打开两篇时，后一次在前一次写完之后再读、再写，不会互相覆盖 */
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.#dataDir = dataDir;
  }

  #serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.#queues.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }

  async get(vaultPath: string): Promise<VaultState> {
    try {
      const raw: unknown = JSON.parse(await fs.readFile(await this.#file(vaultPath), "utf8"));
      if (isPlainObject(raw)) {
        const lastOpened = typeof raw.lastOpened === "string" ? raw.lastOpened : null;
        const recent = Array.isArray(raw.recent)
          ? raw.recent.filter((item): item is string => typeof item === "string").slice(0, RECENT_LIMIT)
          : [];
        return { lastOpened, recent };
      }
    } catch {
      // 没有或读不出：当作没有记录
    }
    return { lastOpened: null, recent: [] };
  }

  /** 打开了一篇：记成上次打开的（R-9，首页也算）；首页不进最近打开（S-2） */
  opened(vaultPath: string, docPath: string): Promise<VaultState> {
    return this.#serialize(vaultPath, async () => {
      const current = await this.get(vaultPath);
      const next: VaultState = {
        lastOpened: docPath,
        recent: docPath ? [docPath, ...current.recent.filter((item) => item !== docPath)].slice(0, RECENT_LIMIT) : current.recent,
      };
      await writeFileAtomic(await this.#file(vaultPath), `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async #file(vaultPath: string): Promise<string> {
    return path.join(this.#dataDir, "vaults", await vaultId(vaultPath), "state.json");
  }
}
