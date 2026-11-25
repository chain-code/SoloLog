import { on } from "node:events";
import {
  AppError,
  commandInputs,
  errorMessage,
  type AiStreamEvent,
  type AppInfo,
  type Core,
  type ErrorCode,
  type IndexStatus,
  type JobLogEvent,
  type JobState,
  type MenuItem,
  type VaultChangedEvent,
} from "@sololog/core";
import { initTRPC, type TRPCError } from "@trpc/server";
import { isAllowedExternalUrl } from "./externalUrl.ts";
import { type McpLaunch, mcpCommandOf } from "./mcpCommand.ts";

/** 路由要用的平台能力；Electron 的实现在 platform.ts，测试里换成假的 */
export interface Platform {
  appInfo(): AppInfo;
  pickFolder(title: string): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  /** 系统原生的右键菜单（L-8、L-11）：返回选中的那一项的 id，没选返回 null */
  popupMenu(items: MenuItem[]): Promise<string | null>;
  /** MCP 服务在这台电脑上的位置（C-8） */
  mcpLaunch(): McpLaunch;
}

export interface RouterContext {
  core: Core;
  platform: Platform;
}

interface IssueLike {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

function hasIssues(value: unknown): value is { issues: ReadonlyArray<IssueLike> } {
  return typeof value === "object" && value !== null && Array.isArray((value as { issues?: unknown }).issues);
}

function describeIssues(issues: ReadonlyArray<IssueLike>): string {
  return issues
    .map((issue) => (issue.path.length > 0 ? `${issue.path.map(String).join(".")}：${issue.message}` : issue.message))
    .join("；");
}

export interface ErrorView {
  message: string;
  appCode: ErrorCode;
  details?: Record<string, unknown>;
}

/**
 * 出错时交给界面的内容（docs/architecture.md 4.1 节）：message 是中文；
 * 业务错误（AppError）带回 code 和 details，参数不对、来源不明报 bad_request，其余是 internal。
 */
export function describeError(error: TRPCError): ErrorView {
  const cause = error.cause;
  if (cause instanceof AppError) {
    return cause.details
      ? { message: cause.message, appCode: cause.code, details: cause.details }
      : { message: cause.message, appCode: cause.code };
  }
  if (error.code === "BAD_REQUEST" && hasIssues(cause)) {
    return { message: `参数不对：${describeIssues(cause.issues)}`, appCode: "bad_request" };
  }
  if (error.code === "FORBIDDEN") {
    return { message: "拒绝来源不明的请求", appCode: "bad_request" };
  }
  if (error.code === "NOT_FOUND") {
    return { message: "没有这个命令", appCode: "bad_request" };
  }
  return { message: `内部错误：${errorMessage(cause ?? error)}`, appCode: "internal" };
}

/** 意料之外的错误才记日志；业务错误、参数不对、来源不明在别处已经有交代 */
export function isUnexpected(error: TRPCError): boolean {
  return describeError(error).appCode === "internal";
}

const t = initTRPC.context<RouterContext>().create({
  isServer: true,
  isDev: false,
  errorFormatter({ shape, error }) {
    const view = describeError(error);
    return { ...shape, message: view.message, data: { ...shape.data, appCode: view.appCode, details: view.details } };
  },
});

const procedure = t.procedure;
const input = commandInputs;

/**
 * 界面能调的命令（docs/architecture.md 4.2 节）。用 electron-trpc 挂到 IPC 上（ipc.ts）；
 * 参数由 tRPC 按 core/contract 的 schema 校验，业务都交给 core。读的用 query，有改动或副作用的用 mutation。
 */
export const appRouter = t.router({
  app: t.router({
    info: procedure.query(({ ctx }) => ctx.platform.appInfo()),
  }),
  settings: t.router({
    get: procedure.query(({ ctx }) => ctx.core.settings.view()),
    save: procedure.input(input["settings.save"]).mutation(({ ctx, input }) => ctx.core.settings.save(input)),
    pickFolder: procedure
      .input(input["settings.pickFolder"])
      .mutation(({ ctx, input }) => ctx.platform.pickFolder(input.title)),
    /** C-8：登记 MCP 用的命令 */
    mcpCommand: procedure.query(({ ctx }) => mcpCommandOf(ctx.platform.mcpLaunch(), ctx.platform.appInfo().platform)),
  }),
  vault: t.router({
    status: procedure.query(({ ctx }) => ctx.core.vault.status()),
    tree: procedure.input(input["vault.tree"]).query(({ ctx, input }) => ctx.core.vault.tree(input.refresh ?? false)),
    tags: procedure.query(({ ctx }) => ctx.core.vault.tags()),
    /** K-3：内容仓库在外面被改了 */
    onChanged: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "vault.changed", { signal })) {
        yield event as VaultChangedEvent;
      }
    }),
  }),
  doc: t.router({
    read: procedure.input(input["doc.read"]).query(({ ctx, input }) => ctx.core.vault.readDoc(input.path)),
    save: procedure
      .input(input["doc.save"])
      .mutation(({ ctx, input }) => ctx.core.vault.saveDoc(input.path, input.body, input.version)),
    setProps: procedure
      .input(input["doc.setProps"])
      .mutation(({ ctx, input }) => ctx.core.vault.setDocProps(input.path, input.patch, input.version)),
    create: procedure.input(input["doc.create"]).mutation(({ ctx, input }) => ctx.core.vault.createDoc(input.section, input.name)),
    rename: procedure.input(input["doc.rename"]).mutation(({ ctx, input }) => ctx.core.vault.renameDoc(input.path, input.name)),
    move: procedure.input(input["doc.move"]).mutation(({ ctx, input }) => ctx.core.vault.moveDoc(input.path, input.section)),
    trash: procedure.input(input["doc.trash"]).mutation(async ({ ctx, input }) => {
      await ctx.core.vault.trashDoc(input.path);
      return null;
    }),
  }),
  section: t.router({
    create: procedure
      .input(input["section.create"])
      .mutation(({ ctx, input }) => ctx.core.vault.createSection(input.parent, input.name)),
    rename: procedure
      .input(input["section.rename"])
      .mutation(({ ctx, input }) => ctx.core.vault.renameSection(input.path, input.name)),
    move: procedure
      .input(input["section.move"])
      .mutation(({ ctx, input }) => ctx.core.vault.moveSection(input.path, input.parent)),
    trash: procedure.input(input["section.trash"]).mutation(async ({ ctx, input }) => {
      await ctx.core.vault.trashSection(input.path);
      return null;
    }),
    stats: procedure.input(input["section.stats"]).query(({ ctx, input }) => ctx.core.vault.sectionStats(input.path)),
    setProps: procedure
      .input(input["section.setProps"])
      .mutation(({ ctx, input }) => ctx.core.vault.setSectionProps(input.path, input.patch, input.version)),
  }),
  asset: t.router({
    insert: procedure
      .input(input["asset.insert"])
      .mutation(({ ctx, input }) => ctx.core.vault.insertImage(input.doc, input.name, input.bytes)),
  }),
  typora: t.router({
    open: procedure.input(input["typora.open"]).mutation(async ({ ctx, input }) => {
      await ctx.core.vault.openInTypora(input.path);
      return null;
    }),
  }),
  menu: t.router({
    popup: procedure.input(input["menu.popup"]).mutation(({ ctx, input }) => ctx.platform.popupMenu(input.items)),
  }),
  state: t.router({
    get: procedure.query(({ ctx }) => ctx.core.state.get()),
    opened: procedure.input(input["state.opened"]).mutation(({ ctx, input }) => ctx.core.state.opened(input.path)),
  }),
  jobs: t.router({
    /** J-1、J-2：开始一个任务，马上返回；过程由 onState、onLog 推送。要用的仓库被占用时报 busy */
    start: procedure.input(input["jobs.start"]).mutation(({ ctx, input }) => ctx.core.jobs.start(input.kind)),
    /** 打开一个已经在跑的任务时先取全量（docs/architecture.md 4.3 节） */
    get: procedure.input(input["jobs.get"]).query(({ ctx, input }) => ctx.core.jobs.get(input.id)),
    /** J-6 最近的任务 */
    list: procedure.query(({ ctx }) => ctx.core.jobs.list()),
    /** J-4 取消 */
    cancel: procedure.input(input["jobs.cancel"]).mutation(({ ctx, input }) => {
      ctx.core.jobs.cancel(input.id);
      return null;
    }),
    /** J-1、J-5：任务的阶段、状态、消息、结果 */
    onState: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "job.state", { signal })) {
        yield event as JobState;
      }
    }),
    /** J-3：任务新增的日志行 */
    onLog: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "job.log", { signal })) {
        yield event as JobLogEvent;
      }
    }),
  }),
  git: t.router({
    /** P-3 未上传的改动 */
    changes: procedure.query(({ ctx }) => ctx.core.git.changes()),
    diff: procedure.input(input["git.diff"]).query(({ ctx, input }) => ctx.core.git.diff(input.path)),
  }),
  search: t.router({
    /** S-1 全文搜索：按文章合并，带命中的小节、上下文、高亮位置 */
    fulltext: procedure.input(input["search.fulltext"]).query(({ ctx, input }) => ctx.core.search.fulltext(input.q, input.limit)),
    /** S-2 快速打开：没输入时是最近打开的 */
    quickOpen: procedure.input(input["search.quickOpen"]).query(({ ctx, input }) => ctx.core.search.quickOpen(input.q)),
    status: procedure.query(({ ctx }) => ctx.core.search.status()),
    /** S-7 打开「语义」开关的搜索：字面、语义合在一起，标出命中方式 */
    semantic: procedure.input(input["search.semantic"]).query(({ ctx, input }) => ctx.core.search.semantic(input.q, input.limit)),
    /** S-1：建索引的进度 */
    onProgress: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "index.progress", { signal })) {
        yield event as IndexStatus;
      }
    }),
  }),
  /** A-1、X-5：密钥只进不出，界面只知道填没填（ai.status） */
  secrets: t.router({
    set: procedure.input(input["secrets.set"]).mutation(({ ctx, input }) => ctx.core.secrets.set(input.name, input.value)),
    clear: procedure.input(input["secrets.clear"]).mutation(({ ctx, input }) => ctx.core.secrets.clear(input.name)),
    test: procedure.input(input["secrets.test"]).mutation(({ ctx, input }) =>
      ctx.core.secrets.test(input.name, {
        ...(input.model ? { model: input.model } : {}),
        ...(input.embedModel ? { embedModel: input.embedModel } : {}),
        ...(input.embedBaseUrl ? { embedBaseUrl: input.embedBaseUrl } : {}),
      }),
    ),
  }),
  /** 应用内的 AI（A-2～A-11，docs/architecture.md 第 7 节） */
  ai: t.router({
    status: procedure.query(({ ctx }) => ctx.core.ai.status()),
    ask: procedure.input(input["ai.ask"]).mutation(({ ctx, input }) =>
      ctx.core.ai.ask({
        question: input.question,
        scope: input.scope,
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input.docPath !== undefined ? { docPath: input.docPath } : {}),
        ...(input.docText !== undefined ? { docText: input.docText } : {}),
      }),
    ),
    assist: procedure.input(input["ai.assist"]).mutation(({ ctx, input }) =>
      ctx.core.ai.assist({
        action: input.action,
        docPath: input.docPath,
        selection: input.selection,
        before: input.before,
        after: input.after,
        ...(input.instruction ? { instruction: input.instruction } : {}),
        ...(input.docText !== undefined ? { docText: input.docText } : {}),
      }),
    ),
    stop: procedure.input(input["ai.stop"]).mutation(({ ctx, input }) => ctx.core.ai.stop(input.streamId)),
    organize: procedure.input(input["ai.organize"]).mutation(({ ctx, input }) => ctx.core.ai.organize(input.docPath)),
    conversations: procedure.query(({ ctx }) => ctx.core.ai.conversations()),
    conversation: procedure.input(input["ai.conversation"]).query(({ ctx, input }) => ctx.core.ai.conversation(input.id)),
    deleteConversation: procedure.input(input["ai.deleteConversation"]).mutation(({ ctx, input }) => ctx.core.ai.deleteConversation(input.id)),
    saveAsDoc: procedure.input(input["ai.saveAsDoc"]).mutation(({ ctx, input }) =>
      ctx.core.ai.saveAsDoc({
        conversationId: input.conversationId,
        title: input.title,
        ...(input.turnId ? { turnId: input.turnId } : {}),
        ...(input.section !== undefined ? { section: input.section } : {}),
      }),
    ),
    /** 流的事件（A-2、A-4）：新增的文字、完成、出错，按流 ID 对上 */
    onEvent: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "ai.event", { signal })) {
        yield event as AiStreamEvent;
      }
    }),
  }),
  meta: t.router({
    /** S-3 标签和各自的文章数 */
    tags: procedure.query(({ ctx }) => ctx.core.meta.tags()),
    byTag: procedure.input(input["meta.byTag"]).query(({ ctx, input }) => ctx.core.meta.byTag(input.tag)),
    /** S-4 链到这篇的、这篇链出去的 */
    links: procedure.input(input["meta.links"]).query(({ ctx, input }) => ctx.core.meta.links(input.path)),
  }),
  capture: t.router({
    /** S-6 快速记录：存进收集箱，返回新文章的路径 */
    save: procedure
      .input(input["capture.save"])
      .mutation(({ ctx, input }) =>
        ctx.core.capture.save({ body: input.body, ...(input.title !== undefined ? { title: input.title } : {}) }),
      ),
  }),
  publish: t.router({
    /** P-5：删掉私有检查找到的、以前留下的文件（界面接着重新发布） */
    deleteStale: procedure
      .input(input["publish.deleteStale"])
      .mutation(({ ctx, input }) => ctx.core.jobs.deleteStale(input.jobId, input.files)),
  }),
  shell: t.router({
    openExternal: procedure.input(input["shell.openExternal"]).mutation(async ({ ctx, input }) => {
      if (!isAllowedExternalUrl(input.url)) {
        throw new AppError("bad_request", "链接地址无效，无法打开");
      }
      await ctx.platform.openExternal(input.url);
      return null;
    }),
  }),
});

export type AppRouter = typeof appRouter;
