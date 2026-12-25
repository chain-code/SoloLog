import type { EventEmitter } from "node:events";
import type { AiFactory } from "../ai/backend.ts";
import type { AskInput } from "../ai/service.ts";
import type { AiConversationSummary, AiConversationView, AiModelOptions, AiStatus, AiStreamEvent, AiStreamStart, AiTestResult, AiTool, OrganizeSuggestion } from "../contract/ai.ts";
import type { CommandArgs } from "../contract/commands.ts";
import type { ChangeEntry, FileDiff, Job, JobKind, JobLogEvent, JobState, UploadApproval, UploadReview } from "../contract/jobs.ts";
import type { IndexStatus } from "../contract/search.ts";
import type { ImageHost, ImageTestResult, SecretStatus } from "../contract/settings.ts";
import type { VaultChangedEvent, VaultState } from "../contract/vault.ts";
import type { ImageFactory } from "../images/service.ts";
import type { createWorkspace } from "../library/application/collection.ts";
import type { summarizeCard } from "../library/check.ts";
import type { Library } from "../library/application/service.ts";
import type { ProjectModel } from "../model.ts";
import type { ProjectEvent } from "../contract/projects.ts";
import type { InstallProbe } from "../contract/install.ts";
import type { RunEvent } from "../contract/runs.ts";
import type { createInstall } from "../install/service.ts";
import type { createRuns } from "../runs/service.ts";
import type { withInventory } from "../projects/inventory.ts";
import type { createAssets } from "../library/authorized.ts";
import type { SearchIndex } from "../index/service.ts";
import type { Logger } from "../logger.ts";
import type { Platform } from "../platform.ts";
import type { createPublication } from "../publish/service.ts";
import type { PublishApproval } from "../contract/publication.ts";
import type { createMemory } from "../memory/index.ts";
import type { MemoryProgress } from "../contract/memory.ts";
import type { SecretCipher } from "../settings/secrets.ts";
import type { McpAccess } from "../workspace/access.ts";
import type { createMcpNotes } from "../workspace/notes.ts";
import type { Preferences } from "../workspace/preferences.ts";
import type { Articles } from "../library/application/articles.ts";
import type { Search } from "../workspace/binding.ts";

export type CoreMode = "app" | "dev" | "mcp" | "test";

export interface CoreOptions {
  github?: (slug: string) => Promise<unknown>;
  githubEndpoint?: string;
  dataDir: string;
  mode: CoreMode;
  logger?: Logger;
  /** CFG-03 由桌面宿主提供的离线主题包位置。 */
  themePath?: string;
  /** 平台能力（回收站等）；不给时删除类操作不可用 */
  platform?: Platform;
  /** 监听内容仓库的外部改动（K-3）；默认测试模式不监听，其余监听 */
  watch?: boolean;
  /** 全文索引（S-1）：应用传 worker 线程里的（WorkerIndex）；不给就在进程内跑 SearchService */
  searchIndex?: (onProgress: (status: IndexStatus) => void) => SearchIndex;
  /** 建全文索引；默认测试模式不建，其余建 */
  index?: boolean;
  /** 用这个内容仓库，不用设置里的（MCP 的 --vault，M-1）：只在内存里，不写进设置 */
  vaultPath?: string;
  /** 系统的加密（X-5，图床的密钥用，3.7 节）：应用传 Electron 的 safeStorage；不给（MCP、测试）就不能存、读密钥 */
  cipher?: SecretCipher;
  /**
   * 应用内的 AI（第 7 节）：应用传 (deps) => new AiService({ ...deps, mcpServer })（从 @sololog/core/ai 引入，
   * mcpServer 是问答时交给 AI 工具的 MCP 服务怎么拉起）；不给（MCP）就是不能用
   */
  ai?: AiFactory;
  projectModel?: ProjectModel;
  installProbe?: InstallProbe;
  openWebsite?(url: string): Promise<void>;
  showOriginal?(path: string): void;
  /** 图床（3.7 节）：应用传 (deps) => new ImageService(deps)（从 @sololog/core/images 引入）；不给（MCP）就是不能用 */
  images?: ImageFactory;
}

export interface CoreEvents {
  "memory.event": [MemoryProgress];
  "vault.changed": [VaultChangedEvent];
  "job.state": [JobState];
  "job.log": [JobLogEvent];
  "index.progress": [IndexStatus];
  /** AI 的流（A-2、A-4）：新增的文字、完成、出错 */
  "ai.event": [AiStreamEvent];
  "projects.event": [ProjectEvent];
  "runs.event": [RunEvent];
}

export interface Core {
  mcp: McpAccess;
  memory: ReturnType<typeof createMemory>;
  mcpNotes: ReturnType<typeof createMcpNotes>;
  readonly workspace: ReturnType<typeof createWorkspace>;
  readonly library: Library & {
    check(input:CommandArgs<"library.check">):Promise<void>;
    summarize(input:CommandArgs<"library.summarize">):ReturnType<typeof summarizeCard>;
    summarizeAbility(input:CommandArgs<"library.summarizeAbility">):ReturnType<typeof summarizeCard>;
  };
  readonly projects: ReturnType<typeof withInventory>;
  readonly install: ReturnType<typeof createInstall>;
  readonly runs: ReturnType<typeof createRuns>;
  readonly assets: ReturnType<typeof createAssets>;
  readonly events: EventEmitter<CoreEvents>;
  settings: Preferences;
  vault: Articles;
  /** 图床（E-10、C-3，docs/architecture.md 3.7 节） */
  images: {
    /** 传一张图片，返回网址；还没配图床时不传，报 not_configured */
    upload(bytes: Uint8Array, type: string): Promise<{ url: string }>;
    /** 用设置窗口里正填着的值和存好的密钥，传一个小文件再删掉 */
    test(config: ImageHost): Promise<ImageTestResult>;
    /** 从 PicGo 导入：密钥直接存好，返回表单的其余项 */
    importPicgo(): Promise<ImageHost>;
  };
  /** 图床的密钥（C-3、X-5）：界面只知道填没填 */
  secrets: {
    status(): Promise<SecretStatus>;
    set(value: string): Promise<void>;
    clear(): Promise<void>;
  };
  state: {
    get(): Promise<VaultState>;
    opened(docPath: string): Promise<VaultState>;
  };
  /** 任务（J-1～J-5）：上传、发布 */
  readonly publish: ReturnType<typeof createPublication>;
  jobs: {
    /** 开始一个任务；要用的仓库正被别的任务占用时报 busy（J-2） */
    start(kind: JobKind, review?: UploadApproval, publication?: PublishApproval): JobState;
    get(id: string): Job;
    /** 每种任务最近的一次（J-5） */
    last(): JobState[];
    cancel(id: string): void;
    /** P-5：删掉私有检查找到的、以前留下的文件 */
    deleteStale(jobId: string, files: string[]): Promise<{ deleted: string[] }>;
  };
  /** 内容仓库里未上传的改动（P-3） */
  git: {
    changes(): Promise<UploadReview>;
    diff(filePath: string, scope?: ChangeEntry["scope"]): Promise<FileDiff>;
  };
  /** 全文搜索（S-1） */
  search: Search;
  /** 应用内的 AI（A-1～A-11，docs/architecture.md 第 7 节）；流式的结果经 ai.event 推出去 */
  ai: {
    /** refresh：重新找一遍三个工具的命令（打开设置的「AI」页时） */
    status(refresh?: boolean): Promise<AiStatus>;
    /** 测试一个工具（A-1）：发一句最短的话，会用掉一点额度 */
    test(tool: AiTool, options?: AiModelOptions): Promise<AiTestResult>;
    ask(input: AskInput): Promise<AiStreamStart>;
    apply(token:string):Promise<import("../contract/ai.ts").AiChange>;
    undo(token:string):Promise<import("../contract/ai.ts").AiChange>;
    skill(input:{conversationId:string;turnId:string}):Promise<import("../contract/workspace.ts").DraftInput>;
    article(input:{conversationId:string;turnId?:string;title:string}):Promise<import("../contract/workspace.ts").DraftInput>;
    /** 划词的翻译（A-4） */
    translate(text: string): Promise<AiStreamStart>;
    stop(streamId: string): void;
    organize(docPath: string): Promise<OrganizeSuggestion>;
    conversations(): Promise<AiConversationSummary[]>;
    conversation(id: string): Promise<AiConversationView>;
    deleteConversation(id: string): Promise<void>;
    /** 复制回答（A-12）：这一轮回答的 Markdown */
    answerMarkdown(input: { conversationId: string; turnId: string }): Promise<string>;
  };
  /** 取消运行中的任务、停掉文件监听、写索引的缓存（退出时） */
  close(): Promise<void>;
}
