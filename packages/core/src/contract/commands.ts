import { z } from "zod";
import { AI_SCOPES, ASSIST_ACTIONS, SECRET_NAMES } from "./ai.ts";
import { JOB_KINDS } from "./jobs.ts";
import { URL_SPECIAL } from "./names.ts";
import { docPathSchema } from "./vault.ts";

// 参数校验的报错用中文（X-4）
z.config(z.locales.zhCN());

const pathSetting = z.string().max(4096);
/** 目录的路径：相对 docs/，"" 是 docs/ 本身 */
const sectionPathSchema = z.string().max(2048);
const nameSchema = z.string().max(200);
/** 版本号：文件全部字节的 sha256 前 16 位（docs/architecture.md 3.3 节） */
const versionSchema = z.string().max(64);
const jobIdSchema = z.string().max(100);
/** 对话、一轮、流的 ID（core 生成的「时间-随机」） */
const idSchema = z.string().min(1).max(40);

const embedBaseUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => /^https?:\/\/\S+$/.test(value), "接口地址要是 http:// 或 https:// 开头的网址");

const aiSettingsSchema = z
  .object({
    model: z.string().trim().min(1, "模型不能为空").max(100),
    embedModel: z.string().trim().min(1, "向量模型不能为空").max(100),
    embedBaseUrl: embedBaseUrlSchema,
    excludePrivate: z.boolean(),
  })
  .strict();

/** 编辑器里的正文（有没保存的修改时界面给 AI，A-2「当前文章」、A-4「总结全文」）：和保存的上限一样 */
const docTextSchema = z.string().max(20_000_000);

const propsPatchSchema = z
  .object({
    title: z.string().max(500).nullable().optional(),
    weight: z.number().int().nullable().optional(),
    date: z.string().max(64).nullable().optional(),
    description: z.string().max(5000).nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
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
      backupRootPath: pathSetting.optional(),
      buildCommand: z.string().trim().min(1, "构建命令不能为空").max(4000).optional(),
      inboxDir: z.string().trim().min(1, "收集箱的目录不能为空").max(200).optional(),
      articleTemplate: z.string().max(20000).optional(),
      image: z
        .object({
          policy: z.enum(["repo", "command", "inline"]),
          dir: z
            .string()
            .max(200)
            .refine((value) => !URL_SPECIAL.test(value.trim()), "图片目录的名字里不能有空格和 # % ? ( ) [ ] 这类字符（插进正文的图片地址会失效）"),
          uploadCommand: z.string().max(4000),
        })
        .strict()
        .optional(),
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
  "asset.insert": z
    .object({ doc: docPathSchema, name: nameSchema, bytes: z.instanceof(Uint8Array).refine((value) => value.byteLength <= 20 * 1024 * 1024, "图片不能超过 20MB") })
    .strict(),
  "typora.open": z.object({ path: docPathSchema }).strict(),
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
  "search.quickOpen": z.object({ q: z.string().max(200) }).strict(),
  "meta.byTag": z.object({ tag: z.string().max(100) }).strict(),
  "meta.links": z.object({ path: docPathSchema }).strict(),
  "capture.save": z.object({ title: z.string().max(200).optional(), body: z.string().max(1_000_000) }).strict(),
  "publish.deleteStale": z
    .object({ jobId: jobIdSchema, files: z.array(z.string().min(1).max(4096)).min(1).max(10_000) })
    .strict(),
  // AI（A-1～A-11、S-7，docs/architecture.md 4.2 节）
  "secrets.set": z.object({ name: z.enum(SECRET_NAMES), value: z.string().trim().min(1, "密钥不能为空").max(1000) }).strict(),
  "secrets.clear": z.object({ name: z.enum(SECRET_NAMES) }).strict(),
  /** 测试密钥（A-1）：可以带上设置窗口里还没保存的模型、接口地址 */
  "secrets.test": z
    .object({
      name: z.enum(SECRET_NAMES),
      model: z.string().trim().max(100).optional(),
      embedModel: z.string().trim().max(100).optional(),
      embedBaseUrl: embedBaseUrlSchema.optional(),
    })
    .strict(),
  "ai.ask": z
    .object({
      conversationId: idSchema.optional(),
      question: z.string().trim().min(1, "问题不能为空").max(20_000),
      scope: z.enum(AI_SCOPES),
      docPath: docPathSchema.optional(),
      docText: docTextSchema.optional(),
    })
    .strict(),
  "ai.assist": z
    .object({
      action: z.enum(ASSIST_ACTIONS),
      docPath: docPathSchema,
      selection: z.string().max(200_000),
      before: z.string().max(20_000),
      after: z.string().max(20_000),
      instruction: z.string().trim().max(2000).optional(),
      docText: docTextSchema.optional(),
    })
    .strict(),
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
  "search.semantic": z.object({ q: z.string().trim().min(1).max(200), limit: z.number().int().min(1).max(50).optional() }).strict(),
} satisfies Record<string, z.ZodType>;

export type CommandWithInput = keyof typeof commandInputs;
/** 界面传的参数（有默认值的可以省略） */
export type CommandInput<K extends CommandWithInput> = z.input<(typeof commandInputs)[K]>;
/** 校验之后交给处理函数的参数 */
export type CommandArgs<K extends CommandWithInput> = z.output<(typeof commandInputs)[K]>;

/** 右键菜单的一项（L-8、L-11）；separator 为真时是分隔线 */
export type MenuItem = CommandInput<"menu.popup">["items"][number];
