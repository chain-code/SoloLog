import path from "node:path";
import type { CommandArgs } from "../contract/commands.ts";
import { AppError } from "../contract/errors.ts";
import type { IndexStatus, SearchHit } from "../contract/search.ts";
import type { TreeNode, VaultChangedEvent } from "../contract/vault.ts";
import { type WorkspaceAccess } from "../vault/access.ts";
import { type SearchIndex, SearchService } from "../index/service.ts";
import { type Logger } from "../logger.ts";
import { type Platform } from "../platform.ts";
import { SettingsStore } from "../settings/store.ts";
import { checkVault } from "../settings/vaultCheck.ts";
import { buildTree } from "../vault/tree.ts";
import { VaultSession } from "../vault/session.ts";
import { type VaultChangeBatch, VaultWatcher } from "../vault/watcher.ts";
import { documentBatch } from "./batch.ts";

export interface Search {
  /** dir：只搜这个目录下的（外部工具的 search_notes） */
  fulltext(query: string, limit?: number, options?: { dir?: string; allowedPaths?: string[] }): Promise<SearchHit[]>;
  status(): Promise<IndexStatus>;
}

interface Options {
  dataDir: string;
  mode: string;
  vaultPath?: string;
  watch?: boolean;
  index?: boolean;
  searchIndex?: (onProgress: (status: IndexStatus) => void) => SearchIndex;
}

/** 受管区只通知工作区，索引只消费文库事件。 */
function articleChanges(batch: VaultChangeBatch) {
  const external = batch.bulk || batch.changed.length > 0 || batch.removed.length > 0;
  const notify = external || batch.workspace;
  const changed = [...batch.changed, ...batch.own.changed];
  const removed = [...batch.removed, ...batch.own.removed];
  const index = batch.bulk || changed.length || removed.length ? { changed, removed, bulk: batch.bulk } : null;
  return { external, notify, index };
}

/** S-1 切库后新索引尚未打开，或者查询途中内容变化，都不能展示旧命中。 */
function createSearch(index: SearchIndex, session: VaultSession, root: () => string, version: () => number | undefined): Search {
  return {
    async fulltext(query, limit, options) {
      const path = root();
      if (!path) return [];
      const start = version();
      const current = () => start !== undefined && start === version();
      return session.readIndex(path, current, () => index.search(query, limit, options));
    },
    status: () => index.status(),
  };
}

interface BindingHost {
  options: Options;
  settings: SettingsStore;
  logger: Logger;
  platform: Platform;
  progress(status:IndexStatus):void;
  changed(event:VaultChangedEvent):void;
  release():Promise<void>;
}

type Tree = {vaultPath:string; nodes:TreeNode[]};

/** 一个实例代表一次工作空间会话。切库递增代次，让尚未完成的回调自行失效。 */
class Binding {
  readonly host: BindingHost;
  readonly shouldWatch: boolean;
  readonly indexEnabled: boolean;
  readonly searchIndex: SearchIndex;
  readonly session: VaultSession;
  watcher: VaultWatcher | null = null;
  generation = 0;
  indexedGeneration?: number;
  articleVersion = 0;
  relationVersion = 0;
  batches: Promise<void> = Promise.resolve();
  vaultOverride?: string;
  treeCache: Tree | null = null;
  treeScan: {vaultPath:string; promise:Promise<Tree>} | null = null;

  constructor(host:BindingHost) {
    this.host = host;
    const {options, logger} = host;
    this.shouldWatch = options.watch ?? options.mode !== "test";
    this.indexEnabled = options.index ?? options.mode !== "test";
    this.vaultOverride = options.vaultPath;
    this.session = new VaultSession(logger, options.mode === "mcp", () => this.invalidateTree());
    const progress = (status:IndexStatus) => {
      this.articleVersion++;
      host.progress(status);
    };
    // MCP 只读缓存，不落盘。
    this.searchIndex = options.searchIndex?.(progress) ??
      new SearchService({dataDir:options.dataDir, logger, onProgress:progress, writeCache:options.mode !== "mcp"});
  }

  vaultPathSetting() {
    return this.vaultOverride ?? this.host.settings.value.vaultPath;
  }

  vaultStatus() {
    return checkVault(this.vaultPathSetting());
  }

  invalidateArticles() {
    this.articleVersion++;
    this.invalidateRelations();
  }
  invalidateTree() {
    this.treeCache = null;
    this.invalidateArticles();
  }
  invalidateRelations() {
    this.relationVersion++;
  }

  readonly access: WorkspaceAccess = async (binding, action, enable) => {
    const from = this.generation;
    const root = await this.requireVault();
    if (from !== this.generation) throw new AppError("cancelled", "资料仓库已切换");
    const run = () => this.session.access(root, binding, (files,journal) => {
      files.onChange = key => {
        if (key === "_index.md" || key.startsWith("docs/")) this.invalidateArticles();
        else if (!key.startsWith("inbox/")) this.invalidateRelations();
      };
      files.onSaved = (receipt,edits) => {
        if (from === this.generation && binding === this.session.current()) this.watcher?.noteSaved({ ...receipt,binding },edits);
      };
      return action(files,journal);
    });
    return enable ? this.session.enable(root, run) : run();
  };
  async requireVault(): Promise<string> {
    const status = await this.vaultStatus();
    if (!status.ok) {
      throw new AppError("not_configured", status.problems.join("；") || "内容仓库不可用", {
        setting: "vaultPath",
        problems: status.problems,
      });
    }
    return status.path;
  }

  async context() {
    return { vaultRoot: await this.requireVault(), watcher:this.watcher, platform:this.host.platform };
  }

  async scanTree(vaultPath: string): Promise<Tree> {
    const start = this.generation;
    const nodes = await this.session.read(vaultPath, () => buildTree(path.join(vaultPath, "docs"), { logger:this.host.logger }));
    const result = { vaultPath, nodes };
    if (this.generation === start) this.treeCache = result;
    return result;
  }

  /** 正在扫的目录树：同时来的几次调用等同一次扫描，不各扫一遍（3000 篇时几十遍一起读，第一次要等 10 秒） */
  async cachedTree(refresh: boolean): Promise<Tree> {
    const vaultPath = await this.requireVault();
    await this.session.barrier(vaultPath);
    if (!refresh && this.treeCache?.vaultPath === vaultPath) {
      return this.treeCache;
    }
    if (!refresh && this.treeScan?.vaultPath === vaultPath) {
      return this.treeScan.promise;
    }
    // refresh 要的是现在的样子：重新扫，之后来的调用等这一次
    const promise = this.scanTree(vaultPath).finally(() => {
      if (this.treeScan?.promise === promise) {
        this.treeScan = null;
      }
    });
    this.treeScan = { vaultPath, promise };
    return promise;
  }

  /**
   * K-3：一批改动。有外部改动时重读目录树，推给界面；外部的、应用自己的都交给索引增量更新（S-1）。
   * 按到达的顺序处理；仓库换了就不推了。索引的更新按顺序交出去但不等它做完：索引自己一个接一个处理，
   * 等它的话，启动时建索引的那几秒里外部改动的推送都会被拖住
   */
  onBatch(vaultPath: string, batch: VaultChangeBatch, from = this.generation): Promise<void> {
    this.batches = this.batches.then(() => this.applyBatch(vaultPath,batch,from));
    return this.batches;
  }

  async applyBatch(vaultPath: string, batch: VaultChangeBatch, from: number) {
    if (from !== this.generation) {
      return;
    }
    const { external, notify, index } = articleChanges(batch);
    if (index) this.invalidateArticles();
    if (notify && !await this.notify(vaultPath,batch,from,external)) return;
    if (this.indexEnabled && from === this.generation && index) {
      void this.searchIndex
        .update(index)
        .catch((error: unknown) => this.host.logger.warn("更新全文索引失败", error));
    }
  }

  async notify(vaultPath:string, batch:VaultChangeBatch, from:number, external:boolean) {
    try {
      const nodes = external ? (await this.scanTree(vaultPath)).nodes : [];
      if (from === this.generation) {
        this.host.changed({
          changed: batch.changed, removed: batch.removed, bulk: batch.bulk, tree: nodes,
          ...(batch.workspace ? { workspace:true, scope:batch.scope, receipts:batch.receipts } : {}),
        });
      }
      return true;
    } catch (error) {
      this.host.logger.warn("内容仓库变化后重读目录失败", error);
      return false;
    }
  }

  /** 打开（换了）内容仓库后建索引：在后台进行，进度经 index.progress 推出去（S-1） */
  async openIndex(start = this.generation): Promise<void> {
    if (!this.indexEnabled) {
      return;
    }
    const status = await this.vaultStatus();
    if (status.ok) {
      try {
        await this.session.barrier(status.path);
      } catch (error) {
        this.host.logger.warn("归档待核对，暂不建立索引", error);
        return;
      }
      if (start !== this.generation) return;
      this.indexedGeneration = start;
      void this.searchIndex.open(status.path).catch((error: unknown) => this.host.logger.warn("建立全文索引失败", error));
    }
  }

  async restartWatcher(): Promise<void> {
    this.generation += 1;
    this.session.reset();
    await this.host.release();
    await this.watcher?.close();
    this.watcher = null;
    if (!this.shouldWatch) {
      return;
    }
    const status = await this.vaultStatus();
    if (status.ok) {
      const vaultPath = status.path;
      const from = this.generation;
      this.watcher = new VaultWatcher(vaultPath, (batch) => void this.onBatch(vaultPath, batch, from), this.host.logger,
        articles => articles ? this.invalidateArticles() : this.invalidateRelations());
      this.watcher.start();
    }
  }

  requireVaultPath(): string {
    const vaultPath = this.vaultPathSetting();
    if (!vaultPath) {
      throw new AppError("not_configured", "没有设置内容仓库", { setting: "vaultPath" });
    }
    return vaultPath;
  }

  /** 某个仓库的目录树（AI 一次操作开始时定下的仓库）：是现在的仓库就用缓存，中途换了仓库就现扫一遍那个仓库 */
  async treeOf(root: string): Promise<TreeNode[]> {
    await this.session.barrier(root);
    const cached = await this.cachedTree(false).catch(() => null);
    return cached?.vaultPath === root ? cached.nodes : this.session.read(root, () => buildTree(path.join(root, "docs"), { logger:this.host.logger }));
  }

  async start() {
    const initial = await this.vaultStatus();
    if (initial.ok && initial.path !== this.vaultPathSetting()) {
      if (this.vaultOverride !== undefined || this.host.options.mode === "mcp") {
        // MCP 不写设置（M-1）：规范后的路径只记在内存里
        this.vaultOverride = initial.path;
      } else {
        await this.host.settings.update({ vaultPath: initial.path });
      }
    }
    await this.restartWatcher();
    // X-8 窗口加载与目录扫描并行。首屏和助手共用目录，避免全文索引争用首屏的文件读取。
    if (initial.ok && (this.host.options.mode === "app" || this.host.options.mode === "dev")) {
      const start = this.generation;
      void this.cachedTree(false)
        .catch((error: unknown) => this.host.logger.warn("首次读取目录失败，打开文库时重试", error))
        .then(() => start === this.generation ? this.openIndex(start) : undefined)
        .catch((error: unknown) => this.host.logger.warn("启动全文索引失败", error));
    } else {
      await this.openIndex();
    }
  }

  async reread(scope?:CommandArgs<"vault.reread">) {
    this.invalidateArticles();
    const previous = this.treeCache?.nodes ?? [];
    const source = this.generation;
    const { nodes } = await this.cachedTree(true);
    if (this.indexEnabled && source === this.generation) {
      await this.searchIndex.update(documentBatch(previous,nodes,scope));
    }
    if (source !== this.generation) {
      throw new AppError("cancelled", "资料仓库已切换，请重新读取");
    }
    return nodes;
  }

  async rebind() {
    this.treeCache = null;
    await this.restartWatcher();
    await this.openIndex();
  }

  async close() {
    await this.watcher?.close();
    this.watcher = null;
    await this.searchIndex.close();
  }
}

export function createBinding(options: Options, settings: SettingsStore, logger: Logger, platform: Platform,
  progress: (s:IndexStatus)=>void, changed: (e:VaultChangedEvent)=>void, release: ()=>Promise<void>) {
  const state = new Binding({options,settings,logger,platform,progress,changed,release});
  return {
    session: state.session,
    access: state.access,
    requireVault: () => state.requireVault(),
    requireVaultPath: () => state.requireVaultPath(),
    vaultStatus: () => state.vaultStatus(),
    context: () => state.context(),
    cachedTree: (refresh:boolean) => state.cachedTree(refresh),
    treeOf: (root:string) => state.treeOf(root),
    onBatch: (root:string,batch:VaultChangeBatch) => state.onBatch(root,batch),
    start: () => state.start(),
    rebind: () => state.rebind(),
    invalidateTree: () => state.invalidateTree(),
    invalidateArticles: () => state.invalidateArticles(),
    reread: (scope?:CommandArgs<"vault.reread">) => state.reread(scope),
    close: () => state.close(),
    invalidateBinding: () => { state.generation += 1; },
    relationVersion: () => state.watcher?.reliable ? state.relationVersion : undefined,
    search: createSearch(state.searchIndex, state.session, () => state.vaultPathSetting(),
      () => state.indexedGeneration === state.generation ? state.articleVersion : undefined),
  };
}
