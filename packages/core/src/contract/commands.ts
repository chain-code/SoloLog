import { z } from "zod";
import { AI_MODES, AI_TOOLS, MAX_SELECTION_CHARS } from "./ai.ts";
import { JOB_KINDS } from "./jobs.ts";
import { IMAGE_PROVIDERS } from "./settings.ts";
import { docPathSchema } from "./vault.ts";

// 参数校验的报错用中文（X-4）
z.config(z.locales.zhCN());

/** 单张图片最大 20MB（E-10，4.1 节） */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

const pathSetting = z.string().max(4096);
/** 目录的路径：相对 docs/，"" 是 docs/ 本身 */
const sectionPathSchema = z.string().max(2048);
const nameSchema = z.string().max(200);
/** 版本号：文件全部字节的 sha256 前 16 位（docs/architecture.md 3.3 节） */
const versionSchema = z.string().max(64);
const jobIdSchema = z.string().max(100);
/** 对话、一轮、流的 ID（core 生成的「时间-随机」） */
const idSchema = z.string().min(1).max(40);

const aiSettingsSchema = z.object({ tool: z.enum(AI_TOOLS) }).strict();

/** 图床的设置（C-3）：设置窗口的「保存」和「测试」都用；AccessKey Secret 不在这里（secrets.set，X-5） */
const imageHostSchema = z
  .object({
    provider: z.enum(IMAGE_PROVIDERS),
    accessKeyId: z.string().trim().max(200),
    bucket: z.string().trim().max(100),
    region: z.string().trim().max(100),
    path: z.string().trim().max(500),
    domain: z.string().trim().max(500),
  })
  .strict();

/** 划词的「问 AI」「AI 搜索」（A-4）：选中的文字、前后文（各 1500 字左右）、文章标题 */
const quoteSchema = z
  .object({
    text: z.string().max(MAX_SELECTION_CHARS, "选中的文字太长"),
    before: z.string().max(5_000),
    after: z.string().max(5_000),
    title: z.string().max(500),
  })
  .strict();

const propsPatchSchema = z
  .object({
    title: z.string().max(500).nullable().optional(),
    weight: z.number().int().nullable().optional(),
    private: z.boolean().optional(),
    flat: z.boolean().optional(),
    collapse: z.boolean().optional(),
  })
  .strict();

/**
 * 命令的参数（docs/architecture.md 4.2 节）。命令是主进程 tRPC 路由里的过程（app/src/main/router.ts），
 * 由 tRPC 用这里的 schema 校验参数；界面的表单也可以拿它先校验。没有参数的命令不在这里。
 */
export const commandInputs = {
  "settings.save": z
    .object({
      vaultPath: pathSetting.optional(),
      vaultName: z.string().trim().min(1, "知识库名称不能为空").max(60, "知识库名称最多 60 个字").optional(),
      deployRepoPath: pathSetting.optional(),
      hugoProjectPath: pathSetting.optional(),
      buildCommand: z.string().trim().min(1, "构建命令不能为空").max(4000).optional(),
      inboxDir: z.string().trim().min(1, "收集箱的目录不能为空").max(200).optional(),
      articleTemplate: z.string().max(20000).optional(),
      imageHost: imageHostSchema.optional(),
      ai: aiSettingsSchema.optional(),
    })
    .strict(),
  "settings.pickFolder": z.object({ title: z.string().max(200) }).strict(),
  "vault.tree": z
    .object({ refresh: z.boolean().optional() })
    .strict()
    .default({}),
  "doc.read": z.object({ path: docPathSchema }).strict(),
  "doc.save": z.object({ path: docPathSchema, body: z.string().max(20_000_000), version: versionSchema }).strict(),
  "doc.setProps": z.object({ path: docPathSchema, patch: propsPatchSchema, version: versionSchema }).strict(),
  "doc.create": z.object({ section: sectionPathSchema, name: nameSchema }).strict(),
  "doc.rename": z.object({ path: docPathSchema, name: nameSchema }).strict(),
  "doc.move": z.object({ path: docPathSchema, section: sectionPathSchema }).strict(),
  "doc.trash": z.object({ path: docPathSchema }).strict(),
  "section.create": z.object({ parent: sectionPathSchema, name: nameSchema }).strict(),
  "section.rename": z.object({ path: sectionPathSchema, name: nameSchema }).strict(),
  "section.move": z.object({ path: sectionPathSchema, parent: sectionPathSchema }).strict(),
  "section.trash": z.object({ path: sectionPathSchema }).strict(),
  "section.stats": z.object({ path: sectionPathSchema }).strict(),
  "section.setProps": z.object({ path: sectionPathSchema, patch: propsPatchSchema, version: versionSchema.optional() }).strict(),
  // 图床（E-10、C-3，docs/architecture.md 3.7 节）
  /** 粘贴、拖进正文的图片：字节和类型（image/png 这样），单张最大 20MB（4.1 节） */
  "image.upload": z
    .object({
      bytes: z.instanceof(Uint8Array).refine((value) => value.byteLength <= MAX_IMAGE_BYTES, "图片不能超过 20MB"),
      type: z.string().max(100),
    })
    .strict(),
  /** 「测试」用设置窗口里正填着的值（还没保存也算）和存好的密钥 */
  "image.test": z.object({ config: imageHostSchema }).strict(),
  /** 图床的 AccessKey Secret（C-3）：点「保存密钥」马上存好 */
  "secrets.set": z.object({ value: z.string().trim().min(1, "密钥不能为空").max(1000) }).strict(),
  "menu.popup": z
    .object({
      items: z
        .array(z.object({ id: z.string().max(100), label: z.string().max(100), enabled: z.boolean().optional(), separator: z.boolean().optional() }).strict())
        .max(30),
    })
    .strict(),
  "state.opened": z.object({ path: docPathSchema }).strict(),
  "shell.openExternal": z.object({ url: z.string().max(8192) }).strict(),
  "jobs.start": z.object({ kind: z.enum(JOB_KINDS) }).strict(),
  "jobs.get": z.object({ id: jobIdSchema }).strict(),
  "jobs.cancel": z.object({ id: jobIdSchema }).strict(),
  "git.diff": z.object({ path: z.string().min(1).max(4096) }).strict(),
  "search.fulltext": z.object({ q: z.string().max(200), limit: z.number().int().min(1).max(50).optional() }).strict(),
  "publish.deleteStale": z
    .object({ jobId: jobIdSchema, files: z.array(z.string().min(1).max(4096)).min(1).max(10_000) })
    .strict(),
  // AI（A-1～A-11，docs/architecture.md 4.2 节）
  /** refresh：重新找一遍命令（打开设置的「AI」页时，A-1） */
  "ai.status": z
    .object({ refresh: z.boolean().optional() })
    .strict()
    .default({}),
  /** 测试工具（A-1）：用设置窗口里正选着的那个（还没保存也算） */
  "ai.test": z.object({ tool: z.enum(AI_TOOLS) }).strict(),
  /**
   * 问答（A-2）；quote 是划词的「问 AI」；mode 为 search 是 AI 搜索（question 为空，A-4）；
   * doc 是正在看的文章（首页的路径是空串，没打开文章时不给）
   */
  "ai.ask": z
    .object({
      conversationId: idSchema.optional(),
      question: z.string().trim().max(20_000),
      mode: z.enum(AI_MODES),
      doc: z.object({ path: docPathSchema, title: z.string().max(500) }).strict().optional(),
      quote: quoteSchema.optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      if (value.mode === "ask" && !value.question) {
        ctx.addIssue({ code: "custom", path: ["question"], message: "问题不能为空" });
      }
      if (value.mode === "search" && !value.quote?.text.trim()) {
        ctx.addIssue({ code: "custom", path: ["quote"], message: "AI 搜索要先选中文字" });
      }
    }),
  "ai.translate": z.object({ text: z.string().trim().min(1, "要翻译的文字不能为空").max(MAX_SELECTION_CHARS, "选中的文字太长") }).strict(),
  "ai.stop": z.object({ streamId: idSchema }).strict(),
  "ai.organize": z.object({ docPath: docPathSchema }).strict(),
  "ai.conversation": z.object({ id: idSchema }).strict(),
  "ai.deleteConversation": z.object({ id: idSchema }).strict(),
  "ai.saveAsDoc": z
    .object({
      conversationId: idSchema,
      turnId: idSchema.optional(),
      title: z.string().trim().min(1, "标题不能为空").max(200),
      section: sectionPathSchema.optional(),
    })
    .strict(),
  "ai.answerMarkdown": z.object({ conversationId: idSchema, turnId: idSchema }).strict(),
} satisfies Record<string, z.ZodType>;

export type CommandWithInput = keyof typeof commandInputs;
/** 界面传的参数（有默认值的可以省略） */
export type CommandInput<K extends CommandWithInput> = z.input<(typeof commandInputs)[K]>;
/** 校验之后交给处理函数的参数 */
export type CommandArgs<K extends CommandWithInput> = z.output<(typeof commandInputs)[K]>;

/** 右键菜单的一项（L-8、L-11）；separator 为真时是分隔线 */
export type MenuItem = CommandInput<"menu.popup">["items"][number];
