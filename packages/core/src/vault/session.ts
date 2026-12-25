import { randomUUID } from "node:crypto";
import { AppError } from "../contract/errors.ts";
import type { Logger } from "../logger.ts";
import { vaultId } from "../settings/state.ts";
import { statOrNull } from "../util/fsx.ts";
import { VaultLock, vaultLockBase } from "../util/vaultLock.ts";
import { inspectFormat } from "./format.ts";
import { trackedChange } from "./identities.ts";
import { recover } from "./transaction.ts";
import { WorkspaceFiles } from "./workspace.ts";

type Action<T> = (files: WorkspaceFiles, journal: string) => Promise<T>;

/** 绑定只在本进程内流转。另一个检出目录即使具有相同来源号也不能接收本窗口的迟到写入。 */
export class VaultSession {
  private readonly locks = new Map<string, VaultLock>();
  private source?: string;
  private binding: string = randomUUID();
  private readonly logger: Logger;
  private readonly external: boolean;
  private readonly invalidate: () => void;

  constructor(logger: Logger, external: boolean, invalidate: () => void) {
    this.logger = logger;
    this.external = external;
    this.invalidate = invalidate;
  }

  reset(source?: string) {
    this.binding = randomUUID();
    this.source = source;
    this.invalidate();
  }

  current = () => this.binding;

  managed<T>(root: string, run: (files: WorkspaceFiles) => Promise<T>) {
    return this.access(root, this.binding, run);
  }

  private async at(root: string, suffix = "") {
    const base = vaultLockBase(await vaultId(root)) + suffix;
    let lock = this.locks.get(base);
    if (!lock) {
      lock = new VaultLock(base, this.logger);
      this.locks.set(base, lock);
    }
    return { lock, journal: base + ".archive.json" };
  }

  private async repair(files: WorkspaceFiles, journal: string, source?: string) {
    if (!(await statOrNull(journal))) return;
    if (this.external) throw new AppError("busy", "请先在桌面端恢复未完成的归档");
    if (await recover(files, journal, source ?? "")) this.invalidate();
  }

  private checkedSource(root: string, lock: VaultLock, journal: string) {
    return lock.strict(async check => {
      const { sourceId } = await inspectFormat(root);
      await this.repair(new WorkspaceFiles(root, check), journal, sourceId);
      check();
      return sourceId;
    });
  }

  async barrier(root: string) {
    const { lock, journal } = await this.at(root);
    if (await statOrNull(journal)) await this.checkedSource(root, lock, journal);
  }

  /** S-1 只在查询前后短暂占锁。恢复事务也会使调用方的内容代次失效。 */
  async readIndex<T>(root: string, current: () => boolean, query: () => Promise<T[]>) {
    const binding = this.binding;
    const valid = () => binding === this.binding && current();
    const { lock, journal } = await this.at(root);
    const source = await this.checkedSource(root, lock, journal);
    if (!valid()) return [];
    const hits = await query();
    if (binding !== this.binding) return [];
    const after = await this.checkedSource(root, lock, journal);
    return valid() && source === after ? hits : [];
  }

  async access<T>(root: string, binding: string | undefined, action: Action<T>) {
    if (this.external) throw new AppError("bad_request", "外部工具不能管理收集箱");
    return this.transaction(root,binding,action);
  }

  /** 只由已登记的外部资料入口调用。不能通过外部客户端恢复本机中断的事务。 */
  async registered<T>(root: string, source: string, verify: () => Promise<void>, action: Action<T>) {
    return this.transaction(root, this.binding, async (files,journal) => {
      if (!source || this.source !== source) throw new AppError("cancelled","资料源与登记不符");
      await verify();
      const result = await action(files,journal);
      await verify();
      return result;
    });
  }

  private async transaction<T>(root: string, binding: string | undefined, action: Action<T>) {
    const start = this.binding;
    const { lock, journal } = await this.at(root);
    return lock.strict(async held => {
      const { sourceId } = await inspectFormat(root);
      if (start !== this.binding) throw new AppError("cancelled", "资料仓库已切换");
      if (this.source !== undefined && this.source !== sourceId) this.reset(sourceId);
      this.source = sourceId;
      const expected = binding ?? this.binding;
      const check = () => {
        held();
        if (expected !== this.binding) throw new AppError("cancelled", "资料仓库已切换，请重新读取");
      };
      check();
      const files = new WorkspaceFiles(root, check);
      await this.repair(files, journal, sourceId);
      const result = await action(files, journal);
      const after = (await inspectFormat(root)).sourceId;
      check();
      if (sourceId && sourceId !== after) throw new AppError("cancelled", "资料源已变化，请重新核对");
      this.source = after;
      return result;
    });
  }

  /** 已启用的资料源与归档共用一把锁。只读端不替桌面处理残留。 */
  async read<T>(root: string, run: () => Promise<T>) {
    const { lock, journal } = await this.at(root);
    const { sourceId } = await inspectFormat(root);
    if (!sourceId && !await statOrNull(journal)) return run();
    return lock.strict(async check => {
      await this.repair(new WorkspaceFiles(root, check), journal, sourceId);
      const result = await run();
      check();
      return result;
    });
  }

  async write<T>(root: string, run: () => Promise<T>, before?: string, next?: (result: T) => string | undefined) {
    const { lock, journal } = await this.at(root);
    if (!(await inspectFormat(root)).sourceId && !(await statOrNull(journal))) {
      return lock.run(run);
    }
    return lock.strict(async check => {
      const files = new WorkspaceFiles(root, check);
      const { sourceId } = await inspectFormat(root);
      await this.repair(files, journal, sourceId);
      if (!sourceId || !before) return run();
      return trackedChange(files, before, run, next ?? (() => before), {journal,sourceId});
    });
  }

  /** 原上传和发布可并行。首次启用须同时等到两个旧入口都空闲。 */
  async enable<T>(root: string, action: () => Promise<T>) {
    const upload = await this.at(root, ".upload");
    const publish = await this.at(root, ".publish");
    return upload.lock.strict(() => publish.lock.strict(action));
  }

  async deliver<T>(root: string, kind: "upload" | "publish", action: () => Promise<T>) {
    if (!root) return action();
    const { lock } = await this.at(root, "." + kind);
    return lock.strict(action);
  }
}
