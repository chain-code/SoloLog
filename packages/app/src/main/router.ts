import { type EventEmitter, on } from "node:events";
import {
  AppError,
  commandInputs,
  errorMessage,
  type AiStreamEvent,
  type Core,
  type ErrorCode,
  type IndexStatus,
  type JobLogEvent,
  type JobState,
  type MemoryProgress,
  type ProjectEvent,
  type RunEvent,
  type MenuItem,
  type VaultChangedEvent,
} from "@sololog/core";
import { initTRPC, type TRPCError } from "@trpc/server";
import { isAllowedExternalUrl } from "./externalUrl.ts";
import { type McpLaunch, mcpCommandOf } from "./mcpCommand.ts";

/** 路由要用的平台能力；Electron 的实现在 platform.ts，测试里换成假的 */
export interface Platform {
  /** 系统这边来的事件：command（在系统菜单里点的命令，U-2） */
  readonly events: EventEmitter;
  readonly platform: NodeJS.Platform;
  pickFolder(title: string, existingOnly?: boolean): Promise<string | null>;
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
    /** U-2：在系统菜单里点的命令（S-5 登记的 id），界面照着执行 */
    onCommand: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [id] of on(ctx.platform.events, "command", { signal })) {
        yield id as string;
      }
    }),
  }),
  settings: t.router({
    get: procedure.query(({ ctx }) => ctx.core.settings.view()),
    save: procedure.input(input["settings.save"]).mutation(({ ctx, input }) => ctx.core.settings.save(input)),
    checkVault: procedure.input(input["settings.checkVault"]).query(({ ctx, input }) => ctx.core.settings.checkVault(input)),
    clone: procedure.input(input["settings.clone"]).mutation(({ ctx, input, signal }) => ctx.core.settings.clone(input, signal)),
    checkSite: procedure.input(input["settings.checkSite"]).mutation(({ ctx, input }) => ctx.core.settings.checkSite(input)),
    pickFolder: procedure
      .input(input["settings.pickFolder"])
      .mutation(({ ctx, input }) => ctx.platform.pickFolder(input.title)),
    /** C-8：登记 MCP 用的命令 */
    mcpCommand: procedure.query(({ ctx }) => mcpCommandOf(ctx.platform.mcpLaunch(), ctx.platform.platform)),
  }),
  mcp: t.router({
    view: procedure.query(({ ctx }) => ctx.core.mcp.view()),
    migrate: procedure.input(input["mcp.migrate"]).mutation(({ ctx, input }) => ctx.core.mcp.migrate(input)),
    register: procedure.input(input["mcp.register"]).mutation(async ({ ctx, input }) => {
      const issued = await ctx.core.mcp.register(input);
      return mcpCommandOf(ctx.platform.mcpLaunch(), ctx.platform.platform, issued);
    }),
    change: procedure.input(input["mcp.change"]).mutation(({ ctx, input }) => ctx.core.mcp.change(input)),
    revoke: procedure.input(input["mcp.revoke"]).mutation(({ ctx, input }) => ctx.core.mcp.revoke(input)),
  }),
  library: t.router({
    summarize: procedure.input(input["library.summarize"]).mutation(({ctx,input}) => ctx.core.library.summarize(input)),
    summarizeAbility: procedure.input(input["library.summarizeAbility"]).mutation(({ctx,input}) => ctx.core.library.summarizeAbility(input)),
    check: procedure.input(input["library.check"]).mutation(({ctx,input}) => ctx.core.library.check(input)),
    list: procedure.input(input["library.list"]).query(({ ctx, input }) => ctx.core.library.list(input)),
    folders: procedure.input(input["library.folders"]).query(({ ctx, input }) => ctx.core.library.folders(input)),
    folderImpact: procedure.input(input["library.folderImpact"]).query(({ ctx, input }) => ctx.core.library.folderImpact(input)),
    changeFolder: procedure.input(input["library.changeFolder"]).mutation(({ ctx, input }) => ctx.core.library.changeFolder(input)),
    createAbility: procedure.input(input["library.createAbility"]).mutation(({ ctx, input }) => ctx.core.library.createAbility(input)),
    createFolder: procedure.input(input["library.createFolder"]).mutation(({ ctx, input }) => ctx.core.library.createFolder(input)),
    detail: procedure.input(input["library.detail"]).query(({ ctx, input }) => ctx.core.library.detail(input)),
    searchAbilityFiles: procedure.input(input["library.searchAbilityFiles"]).query(({ ctx, input }) => ctx.core.library.searchAbilityFiles(input)),
    file: procedure.input(input["library.file"]).query(({ ctx, input }) => ctx.core.library.file(input)),
    update: procedure.input(input["library.update"]).mutation(({ ctx, input }) => ctx.core.library.update(input)),
    visibility: procedure.input(input["library.visibility"]).mutation(({ ctx, input }) => ctx.core.library.visibility(input)),
    impact: procedure.input(input["library.impact"]).mutation(({ ctx, input }) => ctx.core.library.impact(input)),
    remove: procedure.input(input["library.remove"]).mutation(({ ctx, input }) => ctx.core.library.remove(input)),
    undoAbility: procedure.input(input["library.undoAbility"]).mutation(({ctx,input})=>ctx.core.library.undoAbility(input)),
    bookmark: procedure.input(input["library.bookmark"]).mutation(({ ctx, input }) => ctx.core.library.bookmark(input)),
    refresh: procedure.input(input["library.refresh"]).mutation(({ ctx, input }) => ctx.core.library.refresh(input)),
    imports: procedure.input(input["library.imports"]).query(({ ctx, input }) => ctx.core.library.imports(input)),
    links: procedure.input(input["library.links"]).query(({ ctx, input }) => ctx.core.library.links(input)),
    link: procedure.input(input["library.link"]).mutation(({ ctx, input }) => ctx.core.library.link(input)),
    unlink: procedure.input(input["library.unlink"]).mutation(({ ctx, input }) => ctx.core.library.unlink(input)),
    history: procedure.input(input["library.history"]).query(({ ctx, input }) => ctx.core.library.history(input)),
    compare: procedure.input(input["library.compare"]).mutation(({ ctx, input }) => ctx.core.library.compare(input)),
    release: procedure.input(input["library.release"]).mutation(({ ctx, input }) => ctx.core.library.release(input)),
    restore: procedure.input(input["library.restore"]).mutation(({ ctx, input }) => ctx.core.library.restore(input)),
  }),
  install: t.router({
    plan: procedure.input(input["install.plan"]).mutation(({ ctx, input }) => ctx.core.install.plan(input)),
    confirm: procedure.input(input["install.confirm"]).mutation(({ ctx, input }) => ctx.core.install.confirm(input)),
    cancel: procedure.input(input["install.cancel"]).mutation(({ ctx, input }) => ctx.core.install.cancel(input)),
    list: procedure.input(input["install.list"]).query(({ ctx, input }) => ctx.core.install.list(input)),
    unbind: procedure.input(input["install.unbind"]).mutation(({ ctx, input }) => ctx.core.install.unbind(input)),
  }),
  runs: t.router({
    pending: procedure.input(input["runs.pending"]).query(({ ctx, input }) => ctx.core.runs.pending(input)),
    prepare: procedure.input(input["runs.prepare"]).mutation(({ ctx, input }) => ctx.core.runs.prepare(input)),
    step: procedure.input(input["runs.step"]).mutation(({ ctx, input }) => ctx.core.runs.step(input)),
    resolve: procedure.input(input["runs.resolve"]).mutation(({ ctx, input }) => ctx.core.runs.resolve(input)),
    cancel: procedure.input(input["runs.cancel"]).mutation(({ ctx, input }) => ctx.core.runs.cancel(input)),
    reveal: procedure.input(input["runs.reveal"]).mutation(({ ctx, input }) => ctx.core.runs.reveal(input)),
    save: procedure.input(input["runs.save"]).mutation(({ ctx, input }) => ctx.core.runs.save(input)),
    review: procedure.input(input["runs.review"]).mutation(({ ctx, input }) => ctx.core.runs.review(input)),
    append: procedure.input(input["runs.append"]).mutation(({ ctx, input }) => ctx.core.runs.append(input)),
    onEvent: procedure.input(input["runs.onEvent"]).subscription(async function* ({ ctx, input, signal }) {
      for await (const [value] of on(ctx.core.events, "runs.event", { signal })) {
        const event = value as RunEvent;
        if (event.token === input.token) yield event;
      }
    }),
  }),
  memory: t.router({
    status: procedure.query(({ctx})=>ctx.core.memory.status()),
    inspect: procedure.query(({ctx})=>ctx.core.memory.inspect()),
    banks: procedure.input(input["memory.banks"]).query(({ctx,input})=>ctx.core.memory.banks(input)),
    list: procedure.input(input["memory.list"]).query(({ctx,input})=>ctx.core.memory.list(input)),
    detail: procedure.input(input["memory.detail"]).query(({ctx,input})=>ctx.core.memory.detail(input)),
    ports: procedure.query(({ctx})=>ctx.core.memory.ports()),
    command: procedure.input(input["memory.command"]).query(({ctx,input})=>ctx.core.memory.command(input)),
    check: procedure.query(({ctx})=>ctx.core.memory.check()),
    preview: procedure.input(input["memory.preview"]).query(({ctx,input})=>ctx.core.memory.preview(input)),
    backupInfo: procedure.query(({ctx})=>ctx.core.memory.backupInfo()),
    desktop: procedure.mutation(({ctx})=>ctx.core.memory.desktop()),
    bind: procedure.input(input["memory.bind"]).mutation(({ctx,input})=>ctx.core.memory.bind(input)),
    deploy: procedure.input(input["memory.deploy"]).mutation(({ctx,input})=>ctx.core.memory.deploy(input)),
    models: procedure.input(input["memory.models"]).mutation(({ctx,input})=>ctx.core.memory.models(input)),
    testModel: procedure.input(input["memory.testModel"]).mutation(({ctx,input})=>ctx.core.memory.testModel(input)),
    applyModel: procedure.input(input["memory.applyModel"]).mutation(({ctx,input})=>ctx.core.memory.applyModel(input)),
    manage: procedure.input(input["memory.manage"]).mutation(({ctx,input})=>ctx.core.memory.manage(input)),
    save: procedure.input(input["memory.save"]).mutation(({ctx,input})=>ctx.core.memory.save(input)),
    backup: procedure.input(input["memory.backup"]).mutation(({ctx,input})=>ctx.core.memory.backup(input)),
    push: procedure.input(input["memory.push"]).mutation(({ctx,input})=>ctx.core.memory.push(input)),
    upgrade: procedure.input(input["memory.upgrade"]).mutation(({ctx,input})=>ctx.core.memory.upgrade(input)),
    onEvent: procedure.subscription(async function* ({ctx,signal}) {
      for await (const [event] of on(ctx.core.events,"memory.event",{signal})) yield event as MemoryProgress;
    }),
  }),
  projects: t.router({
    list: procedure.query(({ ctx }) => ctx.core.projects.list()),
    scan: procedure.input(input["projects.scan"]).query(({ ctx,input }) => ctx.core.projects.scan(input)),
    original: procedure.input(input["projects.original"]).query(({ ctx,input }) => ctx.core.projects.original(input)),
    file: procedure.input(input["projects.file"]).query(({ ctx,input }) => ctx.core.projects.file(input)),
    compare: procedure.input(input["projects.compare"]).query(({ ctx,input }) => ctx.core.projects.compare(input)),
    summarize: procedure.input(input["projects.summarize"]).mutation(({ ctx,input }) => ctx.core.projects.summarize(input)),
    store: procedure.input(input["projects.store"]).mutation(({ ctx,input }) => ctx.core.projects.store(input)),
    select: procedure.mutation(async ({ ctx }) => {
      const path = await ctx.platform.pickFolder("选择本机已有的代码目录", true);
      return path ? ctx.core.projects.select(path) : null;
    }),
    bind: procedure.input(input["projects.bind"]).mutation(({ ctx, input }) => ctx.core.projects.bind(input)),
    prepare: procedure.input(input["projects.prepare"]).mutation(({ ctx, input }) => ctx.core.projects.prepare(input)),
    send: procedure.input(input["projects.send"]).mutation(({ ctx, input }) => ctx.core.projects.send(input)),
    cancel: procedure.input(input["projects.cancel"]).mutation(({ ctx, input }) => ctx.core.projects.cancel(input)),
    status: procedure.input(input["projects.status"]).query(({ ctx, input }) => ctx.core.projects.status(input)),
    collect: procedure.input(input["projects.collect"]).mutation(({ ctx, input }) => ctx.core.projects.collect(input)),
    onEvent: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "projects.event", { signal })) yield event as ProjectEvent;
    }),
  }),
  workspace: t.router({
    list: procedure.query(({ ctx }) => ctx.core.workspace.list()),
    enable: procedure.input(input["workspace.enable"]).mutation(({ ctx, input }) => ctx.core.workspace.enable(input)),
    draft: procedure.input(input["workspace.draft"]).query(({ ctx, input }) => ctx.core.workspace.draft(input)),
    save: procedure.input(input["workspace.save"]).mutation(({ ctx, input }) => ctx.core.workspace.save(input)),
    discard: procedure.input(input["workspace.discard"]).mutation(({ ctx, input }) => ctx.core.workspace.discard(input)),
    archive: procedure.input(input["workspace.archive"]).mutation(({ ctx, input }) => ctx.core.workspace.archive(input)),
    extract: procedure.input(input["workspace.extract"]).query(({ ctx, input }) => ctx.core.workspace.extract(input)),
  }),
  vault: t.router({
    tree: procedure.input(input["vault.tree"]).query(({ ctx, input }) => ctx.core.vault.tree(input.refresh ?? false)),
    reread: procedure.input(input["vault.reread"]).mutation(({ ctx, input }) => ctx.core.vault.reread(input)),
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
    impact: procedure.input(input["section.impact"]).query(({ ctx, input }) => ctx.core.vault.sectionImpact(input)),
    remove: procedure.input(input["section.remove"]).mutation(({ ctx, input }) => ctx.core.vault.removeSection(input)),
    setProps: procedure
      .input(input["section.setProps"])
      .mutation(({ ctx, input }) => ctx.core.vault.setSectionProps(input.path, input.patch, input.version)),
  }),
  /** 图床（E-10、C-3，docs/architecture.md 3.7 节） */
  image: t.router({
    upload: procedure.input(input["image.upload"]).mutation(({ ctx, input }) => ctx.core.images.upload(input.bytes, input.type)),
    test: procedure.input(input["image.test"]).mutation(({ ctx, input }) => ctx.core.images.test(input.config)),
    /** 密钥直接存好，只把表单的其余项交给界面 */
    importPicgo: procedure.mutation(({ ctx }) => ctx.core.images.importPicgo()),
  }),
  /** 图床的密钥（C-3、X-5）：界面只拿到填没填，存、清除马上生效 */
  secrets: t.router({
    status: procedure.query(({ ctx }) => ctx.core.secrets.status()),
    set: procedure.input(input["secrets.set"]).mutation(async ({ ctx, input }) => {
      await ctx.core.secrets.set(input.value);
      return null;
    }),
    clear: procedure.mutation(async ({ ctx }) => {
      await ctx.core.secrets.clear();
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
    start: procedure.input(input["jobs.start"]).mutation(({ ctx, input }) => ctx.core.jobs.start(input.kind, input.review, input.publication)),
    /** 打开一个已经在跑的任务时先取全量（docs/architecture.md 4.3 节） */
    get: procedure.input(input["jobs.get"]).query(({ ctx, input }) => ctx.core.jobs.get(input.id)),
    /** J-5 每种任务最近的一次 */
    last: procedure.query(({ ctx }) => ctx.core.jobs.last()),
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
    diff: procedure.input(input["git.diff"]).query(({ ctx, input }) => ctx.core.git.diff(input.path, input.scope)),
  }),
  search: t.router({
    /** S-1 全文搜索：按文章合并，带命中的小节、上下文、高亮位置 */
    fulltext: procedure.input(input["search.fulltext"]).query(({ ctx, input }) => ctx.core.search.fulltext(input.q, input.limit)),
    status: procedure.query(({ ctx }) => ctx.core.search.status()),
    /** S-1：建索引的进度 */
    onProgress: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "index.progress", { signal })) {
        yield event as IndexStatus;
      }
    }),
  }),
  /** 应用内的 AI（A-1～A-11，docs/architecture.md 第 7 节） */
  ai: t.router({
    /** A-1：选的工具、三个工具找没找到；refresh 时重新找一遍 */
    status: procedure.input(input["ai.status"]).query(({ ctx, input }) => ctx.core.ai.status(input.refresh ?? false)),
    /** A-1：发一句最短的话测试工具（会用掉一点额度） */
    test: procedure.input(input["ai.test"]).mutation(({ ctx, input: { tool, ...options } }) => ctx.core.ai.test(tool, options)),
    ask: procedure.input(input["ai.ask"]).mutation(({ ctx, input }) =>
      ctx.core.ai.ask({
        question: input.question,
        mode: input.mode,
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        ...(input.doc ? { doc: input.doc } : {}),
        ...(input.quote ? { quote: input.quote } : {}),
        ...(input.materials ? { materials: input.materials } : {}),
      }),
    ),
    applyEdit: procedure.input(input["ai.applyEdit"]).mutation(({ ctx,input }) => ctx.core.ai.apply(input.token)),
    undo: procedure.input(input["ai.undo"]).mutation(({ ctx,input }) => ctx.core.ai.undo(input.token)),
    skill: procedure.input(input["ai.skill"]).query(({ ctx,input }) => ctx.core.ai.skill(input)),
    article: procedure.input(input["ai.article"]).query(({ ctx,input }) => ctx.core.ai.article(input)),
    /** A-4：划词的翻译 */
    translate: procedure.input(input["ai.translate"]).mutation(({ ctx, input }) => ctx.core.ai.translate(input.text)),
    stop: procedure.input(input["ai.stop"]).mutation(({ ctx, input }) => ctx.core.ai.stop(input.streamId)),
    organize: procedure.input(input["ai.organize"]).mutation(({ ctx, input }) => ctx.core.ai.organize(input.docPath)),
    conversations: procedure.query(({ ctx }) => ctx.core.ai.conversations()),
    conversation: procedure.input(input["ai.conversation"]).query(({ ctx, input }) => ctx.core.ai.conversation(input.id)),
    deleteConversation: procedure.input(input["ai.deleteConversation"]).mutation(({ ctx, input }) => ctx.core.ai.deleteConversation(input.id)),
    /** A-12：复制回答，这一轮回答的 Markdown */
    answerMarkdown: procedure.input(input["ai.answerMarkdown"]).query(({ ctx, input }) => ctx.core.ai.answerMarkdown(input)),
    /** 流的事件（A-2）：新增的文字、完成、出错，按流 ID 对上 */
    onEvent: procedure.subscription(async function* ({ ctx, signal }) {
      for await (const [event] of on(ctx.core.events, "ai.event", { signal })) {
        yield event as AiStreamEvent;
      }
    }),
  }),
  publish: t.router({
    counts: procedure.input(input["publish.counts"]).query(({ ctx, input }) => ctx.core.publish.counts(input.binding)),
    review: procedure.input(input["publish.review"]).mutation(({ ctx, input }) => ctx.core.publish.review(input)),
    example: procedure.query(({ ctx }) => ctx.core.publish.example()),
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
