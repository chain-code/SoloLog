import { EventEmitter } from "node:events";
import path from "node:path";
import { type AiFactory, unavailableAi } from "./ai/backend.ts";
import type { AskInput, AssistInput, SecretTestOverrides } from "./ai/service.ts";
import { runBackup } from "./backup/backup.ts";
import type {
  AiConversationSummary,
  AiConversationView,
  AiStatus,
  AiStreamEvent,
  AiStreamStart,
  OrganizeSuggestion,
  SecretName,
  SecretTestResult,
} from "./contract/ai.ts";
import type { CommandArgs } from "./contract/commands.ts";
import { AppError } from "./contract/errors.ts";
import type { ChangesView, FileDiff, Job, JobKind, JobLogEvent, JobState } from "./contract/jobs.ts";
import type { DocLinks, DocRef, IndexStatus, SearchHit, SemanticHit, TagCount } from "./contract/search.ts";
import type { Settings, SettingsView } from "./contract/settings.ts";
import type {
  Doc,
  DocPropsPatch,
  SectionStats,
  TreeNode,
  VaultChangedEvent,
  VaultState,
  VaultStatus,
} from "./contract/vault.ts";
import { changeDiff, listChanges } from "./git/changes.ts";
import { runUpload } from "./git/upload.ts";
import { type SearchIndex, SearchService } from "./index/service.ts";
import { splitCommandLine } from "./jobs/process.ts";
import { JobRunner, type JobSpec, repoResource } from "./jobs/runner.ts";
import { consoleLogger, type Logger } from "./logger.ts";
import { noPlatform, type Platform } from "./platform.ts";
import { runPublish } from "./publish/deploy.ts";
import { buildsDrafts, deleteStaleFiles } from "./publish/privateCheck.ts";
import { legacySettingsFile } from "./settings/dataDir.ts";
import { readLegacyPaths } from "./settings/legacy.ts";
import { type SecretCipher, SecretStore } from "./settings/secrets.ts";
import { StateStore, vaultId } from "./settings/state.ts";
import { SettingsStore } from "./settings/store.ts";
import { checkFolderSetting, checkVault } from "./settings/vaultCheck.ts";
import { openInTypora } from "./typora.ts";
import { insertImage, resolveVaultAsset, type VaultAsset } from "./vault/assets.ts";
import {
  createDoc,
  docFile,
  moveDoc,
  type NewDocContent,
  readDoc,
  renameDoc,
  saveDoc,
  setDocProps,
  trashDoc,
  updateDoc,
  type VaultContext,
} from "./vault/docs.ts";
import { splitFile } from "./vault/frontMatterEdit.ts";
import { type CaptureInput, captureNote, ensureInbox } from "./vault/inbox.ts";
import { normalizeRelPath } from "./vault/paths.ts";
import {
  createSection,
  moveSection,
  renameSection,
  sectionStats,
  setSectionProps,
  trashSection,
} from "./vault/sections.ts";
import { buildTree, tagsOf } from "./vault/tree.ts";
import { VaultLock, vaultLockBase } from "./util/vaultLock.ts";
import { type VaultChangeBatch, VaultWatcher } from "./vault/watcher.ts";

export type CoreMode = "app" | "dev" | "mcp" | "test";

export interface CoreOptions {
  dataDir: string;
  mode: CoreMode;
  logger?: Logger;
  /** 旧版设置文件的位置；不给就按系统算（C-6） */
  legacyFile?: string;
  /** 平台能力（回收站等）；不给时删除类操作不可用 */
  platform?: Platform;
  /** 监听内容仓库的外部改动（K-3）；默认测试模式不监听，其余监听 */
  watch?: boolean;
  /** 全文索引（S-1～S-4）：应用传 worker 线程里的（WorkerIndex）；不给就在进程内跑 SearchService */
  searchIndex?: (onProgress: (status: IndexStatus) => void) => SearchIndex;
  /** 建全文索引；默认测试模式不建，其余建 */
  index?: boolean;
  /** 用这个内容仓库，不用设置里的（MCP 的 --vault，M-1）：只在内存里，不写进设置 */
  vaultPath?: string;
  /** 系统的加密（X-5）：应用传 Electron 的 safeStorage；不给（MCP、测试）就不能存、读密钥 */
  cipher?: SecretCipher;
  /** 应用内的 AI（第 7 节）：应用传 (deps) => new AiService(deps)（从 @sololog/core/ai 引入）；不给（MCP）就是不能用 */
  ai?: AiFactory;
}

export type SettingsPatch = CommandArgs<"settings.save">;

export interface CoreEvents {
  "vault.changed": [VaultChangedEvent];
  "job.state": [JobState];
  "job.log": [JobLogEvent];
  "index.progress": [IndexStatus];
  /** AI 的流（A-2、A-4）：新增的文字、完成、出错 */
  "ai.event": [AiStreamEvent];
}

export interface Core {
  readonly dataDir: string;
  readonly mode: CoreMode;
  readonly events: EventEmitter<CoreEvents>;
  settings: {
    current(): Settings;
    view(): Promise<SettingsView>;
    /** 保存设置（C-1～C-3、C-7）：路径不合格时报 bad_request（details.field 指出是哪一项），不保存 */
    save(patch: SettingsPatch): Promise<SettingsView>;
    /** 第一次启动、还没有设置内容仓库时，导入旧版的路径（C-6）。只做一次。返回是否导入了内容仓库 */
    importLegacyOnce(): Promise<boolean>;
  };
  vault: {
    status(): Promise<VaultStatus>;
    /** 目录树常驻内存；refresh 为真时重新扫描（K-5） */
    tree(refresh?: boolean): Promise<TreeNode[]>;
    /** 知识库里已有的标签，用得多的在前（E-9） */
    tags(): Promise<string[]>;
    readDoc(docPath: string): Promise<Doc>;
    resolveAsset(repoRelPath: string): Promise<VaultAsset>;
    saveDoc(docPath: string, body: string, version: string): Promise<{ version: string; recreated: boolean }>;
    setDocProps(docPath: string, patch: DocPropsPatch, version: string): Promise<{ version: string }>;
    /** 一次改正文和属性（外部工具的 update_note）：要么都写进去，要么都不写 */
    updateDoc(docPath: string, change: { body?: string; patch?: DocPropsPatch }, version: string): Promise<{ version: string }>;
    /** 新建文章；content 里的标题、标签、私有、正文一次写好（外部工具的 create_note） */
    createDoc(sectionPath: string, name: string, content?: NewDocContent): Promise<{ path: string; version: string }>;
    renameDoc(docPath: string, name: string): Promise<{ path: string }>;
    moveDoc(docPath: string, sectionPath: string): Promise<{ path: string }>;
    trashDoc(docPath: string): Promise<void>;
    createSection(parentPath: string, name: string): Promise<{ path: string }>;
    renameSection(sectionPath: string, name: string): Promise<{ path: string }>;
    moveSection(sectionPath: string, parentPath: string): Promise<{ path: string }>;
    trashSection(sectionPath: string): Promise<void>;
    sectionStats(sectionPath: string): Promise<SectionStats>;
    setSectionProps(sectionPath: string, patch: DocPropsPatch, version?: string): Promise<{ version: string }>;
    insertImage(docPath: string, name: string, bytes: Uint8Array): Promise<{ src: string }>;
    openInTypora(docPath: string): Promise<void>;
  };
  state: {
    get(): Promise<VaultState>;
    opened(docPath: string): Promise<VaultState>;
  };
  /** 任务（J-1～J-6）：上传、发布、备份 */
  jobs: {
    /** 开始一个任务；要用的仓库正被别的任务占用时报 busy（J-2） */
    start(kind: JobKind): JobState;
    get(id: string): Job;
    list(): JobState[];
    cancel(id: string): void;
    /** P-5：删掉私有检查找到的、以前留下的文件 */
    deleteStale(jobId: string, files: string[]): Promise<{ deleted: string[] }>;
  };
  /** 内容仓库里未上传的改动（P-3） */
  git: {
    changes(): Promise<ChangesView>;
    diff(filePath: string): Promise<FileDiff>;
  };
  /** 全文搜索、快速打开（S-1、S-2） */
  search: {
    /** dir：只搜这个目录下的（外部工具的 search_notes） */
    fulltext(query: string, limit?: number, options?: { dir?: string }): Promise<SearchHit[]>;
    /** 打开「语义」开关的搜索（S-7）：要先生成向量、填好向量服务的密钥 */
    semantic(query: string, limit?: number): Promise<SemanticHit[]>;
    /** 没输入时是最近打开的 10 篇 */
    quickOpen(query: string): Promise<DocRef[]>;
    status(): Promise<IndexStatus>;
  };
  /** 标签、链接（S-3、S-4） */
  meta: {
    tags(): Promise<TagCount[]>;
    byTag(tag: string): Promise<DocRef[]>;
    links(docPath: string): Promise<DocLinks>;
  };
  /** 快速记录（S-6）：存进收集箱 */
  capture: {
    save(input: CaptureInput): Promise<{ path: string }>;
  };
  /** 密钥（A-1、X-5）：界面只知道填没填 */
  secrets: {
    set(name: SecretName, value: string): Promise<void>;
    clear(name: SecretName): Promise<void>;
    /** overrides：设置窗口里还没保存的模型、接口地址（A-1） */
    test(name: SecretName, overrides?: SecretTestOverrides): Promise<SecretTestResult>;
  };
  /** 应用内的 AI（A-2～A-11，docs/architecture.md 第 7 节）；流式的结果经 ai.event 推出去 */
  ai: {
    status(): Promise<AiStatus>;
    ask(input: AskInput): Promise<AiStreamStart>;
    assist(input: AssistInput): Promise<AiStreamStart>;
    stop(streamId: string): void;
    organize(docPath: string): Promise<OrganizeSuggestion>;
    conversations(): Promise<AiConversationSummary[]>;
    conversation(id: string): Promise<AiConversationView>;
    deleteConversation(id: string): Promise<void>;
    /** 存为文章（A-6）：不给目录就放进收集箱 */
    saveAsDoc(input: { conversationId: string; turnId?: string; title: string; section?: string }): Promise<{ path: string }>;
  };
  /** 取消运行中的任务、停掉文件监听、写索引的缓存（退出时） */
  close(): Promise<void>;
}

/** 装配 core（docs/architecture.md 1.3 节）。应用的主进程和 MCP 各调一次。 */
export async function createCore(options: CoreOptions): Promise<Core> {
  const logger = options.logger ?? consoleLogger;
  const platform = options.platform ?? noPlatform;
  const shouldWatch = options.watch ?? options.mode !== "test";
  const indexEnabled = options.index ?? options.mode !== "test";
  // MCP 不写数据目录（M-1）：设置文件坏了也只记日志，不另存一份
  const settings = await SettingsStore.load(options.dataDir, logger, { readOnly: options.mode === "mcp" });
  const states = new StateStore(options.dataDir);
  const events = new EventEmitter<CoreEvents>();
  const onIndexProgress = (status: IndexStatus) => events.emit("index.progress", status);
  // MCP 只读索引的缓存，不写（docs/architecture.md 6.2 节）
  const searchIndex =
    options.searchIndex?.(onIndexProgress) ??
    new SearchService({ dataDir: options.dataDir, logger, onProgress: onIndexProgress, writeCache: options.mode !== "mcp" });
  const runner = new JobRunner({
    onState: (state) => events.emit("job.state", state),
    onLog: (event) => events.emit("job.log", event),
  });
  let treeCache: { vaultPath: string; nodes: TreeNode[]; tags: string[] } | null = null;
  let watcher: VaultWatcher | null = null;
  /** 换一次内容仓库加一：换之前攒下的改动批次不再推给界面 */
  let generation = 0;
  /** 改动批次一个接一个处理，重读的目录树不会乱序 */
  let batches: Promise<void> = Promise.resolve();

  /** 内容仓库的路径：MCP 给了 --vault 用它，不然用设置里的 */
  let vaultOverride = options.vaultPath;
  const vaultPathSetting = () => vaultOverride ?? settings.value.vaultPath;
  const vaultStatus = () => checkVault(vaultPathSetting());

  async function requireVault(): Promise<string> {
    const status = await vaultStatus();
    if (!status.ok) {
      throw new AppError("not_configured", status.problems.join("；") || "内容仓库不可用", {
        setting: "vaultPath",
        problems: status.problems,
      });
    }
    return status.path;
  }

  async function context(): Promise<VaultContext> {
    return { vaultRoot: await requireVault(), settings: settings.value, watcher, platform };
  }

  async function scanTree(vaultPath: string): Promise<{ vaultPath: string; nodes: TreeNode[]; tags: string[] }> {
    const counts = new Map<string, number>();
    const nodes = await buildTree(path.join(vaultPath, "docs"), {
      logger,
      visit: (_relative, fields) => {
        for (const tag of tagsOf(fields)) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
        }
      },
    });
    const tags = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag]) => tag);
    treeCache = { vaultPath, nodes, tags };
    return treeCache;
  }

  /** 正在扫的目录树：同时来的几次调用等同一次扫描，不各扫一遍（M5 核查：3000 篇时几十遍一起读，第一次要等 10 秒） */
  let treeScan: { vaultPath: string; promise: Promise<{ vaultPath: string; nodes: TreeNode[]; tags: string[] }> } | null = null;

  async function cachedTree(refresh: boolean): Promise<{ vaultPath: string; nodes: TreeNode[]; tags: string[] }> {
    const vaultPath = await requireVault();
    if (!refresh && treeCache?.vaultPath === vaultPath) {
      return treeCache;
    }
    if (!refresh && treeScan?.vaultPath === vaultPath) {
      return treeScan.promise;
    }
    // refresh 要的是现在的样子：重新扫，之后来的调用等这一次
    const promise = scanTree(vaultPath).finally(() => {
      if (treeScan?.promise === promise) {
        treeScan = null;
      }
    });
    treeScan = { vaultPath, promise };
    return promise;
  }

  /**
   * K-3：一批改动。有外部改动时重读目录树，推给界面；外部的、应用自己的都交给索引增量更新（S-1）。
   * 按到达的顺序处理；仓库换了就不推了。索引的更新按顺序交出去但不等它做完：索引自己一个接一个处理，
   * 等它的话，启动时建索引的那几秒里外部改动的推送都会被拖住
   */
  function onBatch(vaultPath: string, batch: VaultChangeBatch, from = generation): Promise<void> {
    batches = batches.then(async () => {
      if (from !== generation) {
        return;
      }
      const external = batch.bulk || batch.changed.length > 0 || batch.removed.length > 0;
      if (external) {
        try {
          const { nodes } = await scanTree(vaultPath);
          if (from === generation) {
            events.emit("vault.changed", { changed: batch.changed, removed: batch.removed, bulk: batch.bulk, tree: nodes });
          }
        } catch (error) {
          logger.warn("内容仓库变化后重读目录失败", error);
        }
      }
      if (indexEnabled && from === generation) {
        void searchIndex
          .update({
            changed: [...batch.changed, ...batch.own.changed],
            removed: [...batch.removed, ...batch.own.removed],
            bulk: batch.bulk,
          })
          .catch((error: unknown) => logger.warn("更新全文索引失败", error));
      }
      // A-8：生成过向量的，文章保存、被外部改动后在后台补上；一批里有目录的变化（改名、移动、合并带来的新目录）时把全部文章核对一遍
      if (from === generation) {
        ai.scheduleEmbedUpdate(batch.bulk ? "all" : [...batch.changed, ...batch.own.changed, ...batch.removed, ...batch.own.removed]);
      }
    });
    return batches;
  }

  /** 打开（换了）内容仓库后建索引：在后台进行，进度经 index.progress 推出去（S-1） */
  async function openIndex(): Promise<void> {
    if (!indexEnabled) {
      return;
    }
    const status = await vaultStatus();
    if (status.ok) {
      void searchIndex.open(status.path).catch((error: unknown) => logger.warn("建立全文索引失败", error));
    }
  }

  async function restartWatcher(): Promise<void> {
    generation += 1;
    await watcher?.close();
    watcher = null;
    if (!shouldWatch) {
      return;
    }
    const status = await vaultStatus();
    if (status.ok) {
      const vaultPath = status.path;
      const from = generation;
      watcher = new VaultWatcher(vaultPath, (batch) => void onBatch(vaultPath, batch, from), logger);
      watcher.start();
    }
  }

  async function view(): Promise<SettingsView> {
    return { settings: settings.value, vault: await vaultStatus() };
  }

  function fieldError(field: string, message: string): AppError {
    return new AppError("bad_request", message, { field });
  }

  /** 检查一次设置的改动（C-1～C-3），通过了才保存 */
  async function checkPatch(patch: SettingsPatch): Promise<Partial<Settings>> {
    const next: Partial<Settings> = {};
    if (patch.vaultPath !== undefined) {
      const status = await checkVault(patch.vaultPath);
      if (!status.ok) {
        throw new AppError("bad_request", status.problems.join("；"), { field: "vaultPath", problems: status.problems });
      }
      next.vaultPath = status.path;
    }
    const folders: Array<["deployRepoPath" | "hugoProjectPath" | "backupRootPath", string, boolean]> = [
      ["deployRepoPath", "部署仓库", false],
      ["hugoProjectPath", "Hugo 工程", false],
      ["backupRootPath", "备份目录", true],
    ];
    for (const [key, label, create] of folders) {
      const value = patch[key];
      if (value !== undefined) {
        const checked = await checkFolderSetting(value, label, { create });
        if (!checked.ok) {
          throw fieldError(key, checked.problem);
        }
        next[key] = checked.path;
      }
    }
    if (patch.buildCommand !== undefined) {
      const argv = splitCommandLine(patch.buildCommand);
      if (argv.length === 0) {
        throw fieldError("buildCommand", "构建命令不能为空");
      }
      if (buildsDrafts(argv)) {
        throw fieldError("buildCommand", "构建命令带 -D（--buildDrafts）会把私有文章构建进站点，发布时会被拦下");
      }
      next.buildCommand = patch.buildCommand.trim();
    }
    if (patch.inboxDir !== undefined) {
      try {
        next.inboxDir = normalizeRelPath(patch.inboxDir);
      } catch {
        throw fieldError("inboxDir", "收集箱要填 docs 下的目录（相对 docs，不能有 ..）");
      }
    }
    if (patch.articleTemplate !== undefined) {
      if (splitFile(patch.articleTemplate.trim()).inner === null) {
        throw fieldError("articleTemplate", "文章模板要以 --- 开头、--- 结尾");
      }
      next.articleTemplate = `${patch.articleTemplate.trim()}\n`;
    }
    if (patch.image !== undefined) {
      const dir = patch.image.dir.trim() || ".";
      if (dir !== ".") {
        try {
          normalizeRelPath(dir);
        } catch {
          throw fieldError("image.dir", "图片目录要写相对文章所在目录的路径，不能有 ..");
        }
      }
      if (patch.image.policy === "command" && !patch.image.uploadCommand.trim()) {
        throw fieldError("image.uploadCommand", "选了「上传命令」就要填命令");
      }
      next.image = { policy: patch.image.policy, dir, uploadCommand: patch.image.uploadCommand.trim() };
    }
    if (patch.vaultName !== undefined) {
      next.vaultName = patch.vaultName;
    }
    if (patch.ai !== undefined) {
      next.ai = {
        model: patch.ai.model.trim(),
        embedModel: patch.ai.embedModel.trim(),
        embedBaseUrl: patch.ai.embedBaseUrl.trim().replace(/\/+$/, ""),
        excludePrivate: patch.ai.excludePrivate,
      };
    }
    return next;
  }

  async function withVault<T>(run: (vault: VaultContext) => Promise<T>): Promise<T> {
    return run(await context());
  }

  /** 每个内容仓库一把写锁（util/vaultLock.ts），按真实路径算的仓库 ID 找 */
  const vaultLocks = new Map<string, VaultLock>();

  /**
   * 「读、核对版本号、写」这类改动（M-5）：拿着这个仓库的写锁做，另一个进程（应用和外部工具）同时改时排队，
   * 不会两边都以为成功、一边的改动悄悄丢掉。插图片（可能要跑上传命令）、只读的统计不拿锁。
   */
  async function withVaultWrite<T>(run: (vault: VaultContext) => Promise<T>): Promise<T> {
    const vault = await context();
    const id = await vaultId(vault.vaultRoot);
    let lock = vaultLocks.get(id);
    if (!lock) {
      lock = new VaultLock(vaultLockBase(id), logger);
      vaultLocks.set(id, lock);
    }
    return lock.run(() => run(vault));
  }

  /** 一种任务要占用的仓库、显示的路径、执行的函数；路径取开始那一刻的设置（J-1、J-2） */
  function jobSpec(kind: JobKind): JobSpec {
    const current = settings.value;
    const holds = (...dirs: string[]) => dirs.filter(Boolean).map(repoResource);
    switch (kind) {
      case "upload":
        return {
          kind,
          resources: holds(current.vaultPath),
          paths: [{ label: "内容仓库", path: current.vaultPath }],
          run: (job) => runUpload(job, current.vaultPath),
        };
      case "publish":
        return {
          kind,
          resources: holds(current.hugoProjectPath, current.deployRepoPath),
          paths: [
            { label: "Hugo 工程", path: current.hugoProjectPath },
            { label: "部署仓库", path: current.deployRepoPath },
          ],
          run: (job) =>
            runPublish(job, {
              hugoRoot: current.hugoProjectPath,
              deployRoot: current.deployRepoPath,
              buildCommand: current.buildCommand,
            }),
        };
      case "backup":
        return {
          kind,
          resources: holds(current.vaultPath),
          paths: [
            { label: "内容仓库", path: current.vaultPath },
            { label: "备份目录", path: current.backupRootPath },
          ],
          run: (job) => runBackup(job, { source: current.vaultPath, backupRoot: current.backupRootPath }),
        };
      case "embed":
        return {
          kind,
          // 同一个仓库一次只生成一份向量；不占 git 仓库（只读文章）
          resources: current.vaultPath ? [`embed:${process.platform === "linux" ? current.vaultPath : current.vaultPath.toLowerCase()}`] : [],
          paths: [
            { label: "内容仓库", path: current.vaultPath },
            { label: "向量服务", path: current.ai.embedBaseUrl },
          ],
          // 仓库在创建任务时定下，和面板上显示的一样（中途换了仓库也照样做完这一个）
          run: (job) => ai.runEmbedJob(job, current.vaultPath),
        };
    }
  }

  function requireVaultPath(): string {
    const vaultPath = vaultPathSetting();
    if (!vaultPath) {
      throw new AppError("not_configured", "没有设置内容仓库", { setting: "vaultPath" });
    }
    return vaultPath;
  }

  /** 某个仓库的目录树（AI 一次操作开始时定下的仓库）：是现在的仓库就用缓存，中途换了仓库就现扫一遍那个仓库 */
  async function treeOf(root: string): Promise<TreeNode[]> {
    const cached = await cachedTree(false).catch(() => null);
    return cached?.vaultPath === root ? cached.nodes : buildTree(path.join(root, "docs"), { logger });
  }

  /** 应用内的 AI（第 7 节）：在监听、索引开始之前建好（改动一来就可能要在后台补向量） */
  const ai = (options.ai ?? unavailableAi)({
    dataDir: options.dataDir,
    logger,
    settings: () => settings.value,
    secrets: new SecretStore(options.dataDir, options.cipher, logger),
    vaultRoot: requireVault,
    index: searchIndex,
    // 一次 AI 操作开始时定下的仓库：中途换了仓库照样读原来的（7.1 节）
    readDoc: (root, docPath) => readDoc(root, docPath),
    tree: treeOf,
    // A-6：放进给的目录，不给就是收集箱（不在就建好，C-5）；和别的写入一样拿着写锁；仓库已经换了就不写
    createNote: (root, sectionPath, name, content) =>
      withVaultWrite(async (vault) => {
        if (vault.vaultRoot !== root) {
          throw new AppError("cancelled", "内容仓库换了，没有存");
        }
        return createDoc(vault, sectionPath ?? (await ensureInbox(vault)), name, content);
      }),
    emit: (event) => events.emit("ai.event", event),
  });

  // 以前存下的内容仓库路径可能不是真实路径（大小写、短文件名）：启动时规范一次，
  // 之后比较「换没换仓库」、监听认自己的写入都按真实路径
  const initial = await vaultStatus();
  if (initial.ok && initial.path !== vaultPathSetting()) {
    if (vaultOverride !== undefined || options.mode === "mcp") {
      // MCP 不写设置（M-1）：规范后的路径只记在内存里
      vaultOverride = initial.path;
    } else {
      await settings.update({ vaultPath: initial.path });
    }
  }
  await restartWatcher();
  await openIndex();

  return {
    dataDir: options.dataDir,
    mode: options.mode,
    events,
    settings: {
      current: () => settings.value,
      view,
      async save(patch) {
        if (options.mode === "mcp") {
          throw new AppError("bad_request", "外部工具不能改应用的设置");
        }
        const next = await checkPatch(patch);
        const before = settings.value.vaultPath;
        const excludedBefore = settings.value.ai.excludePrivate;
        await settings.update(next);
        if (settings.value.vaultPath !== before) {
          // 上一个仓库攒着的后台补向量丢掉（对话、向量本来就按仓库分开）
          ai.vaultChanged();
          treeCache = null;
          await restartWatcher();
          await openIndex();
        }
        if (!excludedBefore && settings.value.ai.excludePrivate) {
          // A-9：刚打开「AI 不读取私有文章」，在后台把已有的私有文章的向量删掉
          ai.scheduleEmbedUpdate("all");
        }
        return view();
      },
      async importLegacyOnce() {
        const current = settings.value;
        if (current.legacyImported) {
          return false;
        }
        const file = options.legacyFile ?? legacySettingsFile();
        const legacy = current.vaultPath ? null : await readLegacyPaths(file);
        const patch: Partial<Settings> = { legacyImported: true };
        if (legacy) {
          if (legacy.vaultPath) patch.vaultPath = (await checkVault(legacy.vaultPath)).path;
          if (legacy.deployRepoPath && !current.deployRepoPath) patch.deployRepoPath = legacy.deployRepoPath;
          if (legacy.hugoProjectPath && !current.hugoProjectPath) patch.hugoProjectPath = legacy.hugoProjectPath;
          if (legacy.backupRootPath && !current.backupRootPath) patch.backupRootPath = legacy.backupRootPath;
          logger.info(`已读取旧版设置：${file}`);
        }
        await settings.update(patch);
        if (patch.vaultPath) {
          ai.vaultChanged();
          await restartWatcher();
          await openIndex();
        }
        return Boolean(legacy?.vaultPath);
      },
    },
    vault: {
      status: vaultStatus,
      tree: async (refresh = false) => (await cachedTree(refresh)).nodes,
      tags: async () => (await cachedTree(false)).tags,
      readDoc: async (docPath) => readDoc(await requireVault(), docPath),
      resolveAsset: async (repoRelPath) => resolveVaultAsset(await requireVault(), repoRelPath),
      saveDoc: (docPath, body, version) =>
        withVaultWrite(async (vault) => {
          const saved = await saveDoc(vault, docPath, body, version);
          // 重新创建的文章（K-3）：自己的写入不会触发监听，这里重读目录树，让它回到树上
          if (saved.recreated) {
            void onBatch(vault.vaultRoot, { changed: [docPath], removed: [], bulk: false, own: { changed: [], removed: [] } });
          }
          return saved;
        }),
      setDocProps: (docPath, patch, version) => withVaultWrite((vault) => setDocProps(vault, docPath, patch, version)),
      updateDoc: (docPath, change, version) => withVaultWrite((vault) => updateDoc(vault, docPath, change, version)),
      createDoc: (sectionPath, name, content) => withVaultWrite((vault) => createDoc(vault, sectionPath, name, content)),
      renameDoc: (docPath, name) => withVaultWrite((vault) => renameDoc(vault, docPath, name)),
      moveDoc: (docPath, sectionPath) => withVaultWrite((vault) => moveDoc(vault, docPath, sectionPath)),
      trashDoc: (docPath) => withVaultWrite((vault) => trashDoc(vault, docPath)),
      createSection: (parentPath, name) => withVaultWrite((vault) => createSection(vault, parentPath, name)),
      renameSection: (sectionPath, name) => withVaultWrite((vault) => renameSection(vault, sectionPath, name)),
      moveSection: (sectionPath, parentPath) => withVaultWrite((vault) => moveSection(vault, sectionPath, parentPath)),
      trashSection: (sectionPath) => withVaultWrite((vault) => trashSection(vault, sectionPath)),
      sectionStats: (sectionPath) => withVault((vault) => sectionStats(vault, sectionPath)),
      setSectionProps: (sectionPath, patch, version) => withVaultWrite((vault) => setSectionProps(vault, sectionPath, patch, version)),
      insertImage: (docPath, name, bytes) => withVault((vault) => insertImage(vault, docPath, name, bytes)),
      openInTypora: async (docPath) => openInTypora((await docFile(await requireVault(), docPath)).file),
    },
    state: {
      async get() {
        return states.get(await requireVault());
      },
      async opened(docPath) {
        const vaultPath = await requireVault();
        return states.opened(vaultPath, normalizeRelPath(docPath, { allowEmpty: true }));
      },
    },
    jobs: {
      start: (kind) => runner.start(jobSpec(kind)),
      get: (id) => runner.get(id),
      list: () => runner.list(),
      cancel: (id) => runner.cancel(id),
      async deleteStale(jobId, files) {
        const job = runner.get(jobId);
        const check = job.kind === "publish" ? job.result.privateCheck : undefined;
        if (!check || job.status === "running") {
          throw new AppError("bad_request", "这个任务没有可以删的旧文件");
        }
        const busy = runner.list().find((item) => item.kind === "publish" && item.status === "running");
        if (busy) {
          throw new AppError("busy", "发布任务正在执行", { jobId: busy.id, kind: busy.kind });
        }
        const deleted = await deleteStaleFiles(check, files);
        runner.appendLog(jobId, "info", `已删除 ${deleted.length} 个以前留下的文件`);
        logger.info(`已删除部署仓库里私有文章的旧文件：${deleted.join("、")}`);
        return { deleted };
      },
    },
    git: {
      changes: async () => listChanges(requireVaultPath()),
      diff: async (filePath) => changeDiff(requireVaultPath(), filePath),
    },
    search: {
      fulltext: (query, limit, searchOptions) => searchIndex.search(query, limit, searchOptions),
      semantic: (query, limit = 20) => ai.semantic(query, limit),
      async quickOpen(query) {
        if (query.trim()) {
          return searchIndex.quickOpen(query, 20);
        }
        // 不输入时是最近打开的 10 篇（S-2）：删掉、移走的不算
        return (await searchIndex.refs((await states.get(await requireVault())).recent)).slice(0, 10);
      },
      status: () => searchIndex.status(),
    },
    meta: {
      tags: () => searchIndex.tags(),
      byTag: (tag) => searchIndex.byTag(tag),
      links: async (docPath) => searchIndex.links(normalizeRelPath(docPath)),
    },
    capture: {
      save: (input) => withVaultWrite((vault) => captureNote(vault, input)),
    },
    secrets: {
      set: (name, value) => ai.setSecret(name, value),
      clear: (name) => ai.clearSecret(name),
      test: (name, overrides) => ai.testSecret(name, overrides),
    },
    ai: {
      status: () => ai.status(),
      ask: (input) => ai.ask(input),
      assist: (input) => ai.assist(input),
      stop: (streamId) => ai.stop(streamId),
      // 路径不合规时返回被拒绝的 Promise，不同步抛出
      organize: async (docPath) => ai.organize(normalizeRelPath(docPath)),
      conversations: () => ai.conversations(),
      conversation: (id) => ai.conversation(id),
      deleteConversation: (id) => ai.deleteConversation(id),
      saveAsDoc: async (input) =>
        ai.saveAsDoc({
          conversationId: input.conversationId,
          ...(input.turnId ? { turnId: input.turnId } : {}),
          title: input.title,
          section: input.section === undefined ? null : normalizeRelPath(input.section, { allowEmpty: true }),
        }),
    },
    async close() {
      // 停掉进行中的 AI 生成（等它们存好已经生成的部分）、取消任务（可能要等写 .git/index 的步骤跑完）、
      // 关索引（可能要写缓存）同时做，都在退出的期限里
      await Promise.all([
        ai.close(),
        runner.cancelAll(),
        (async () => {
          await watcher?.close();
          watcher = null;
          await searchIndex.close();
        })(),
      ]);
    },
  };
}
