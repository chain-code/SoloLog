import { z } from "zod";
import type { VaultStatus } from "./vault.ts";

/** 新建文章的模板（C-2），和旧版的一样。 */
export const DEFAULT_ARTICLE_TEMPLATE = [
  "---",
  'title: "{{title}}"',
  "weight: 1",
  "# bookFlatSection: false",
  "# bookToc: true",
  "# bookHidden: false",
  "# bookCollapseSection: false",
  "# bookComments: false",
  "# bookSearchExclude: false",
  "---",
  "",
].join("\n");

const imageSchema = z.object({
  policy: z.enum(["repo", "command", "inline"]).catch("repo"),
  dir: z.string().catch("assets"),
  uploadCommand: z.string().catch(""),
});

/** AI 的默认设置（A-1）：对话模型、向量模型；接口地址默认是 MongoDB Atlas 的（Atlas 建的密钥），Voyage 控制台建的用 https://api.voyageai.com/v1 */
export const DEFAULT_AI_SETTINGS = {
  model: "claude-opus-5-5",
  embedModel: "voyage-4-large",
  embedBaseUrl: "https://ai.mongodb.com/v1",
  excludePrivate: false,
} as const;

const aiSchema = z.object({
  model: z.string().catch(DEFAULT_AI_SETTINGS.model),
  embedModel: z.string().catch(DEFAULT_AI_SETTINGS.embedModel),
  embedBaseUrl: z.string().catch(DEFAULT_AI_SETTINGS.embedBaseUrl),
  excludePrivate: z.boolean().catch(DEFAULT_AI_SETTINGS.excludePrivate),
});

/**
 * 设置文件 settings.json 的格式（docs/architecture.md 2.4 节）。
 * 每一项都带默认值：缺的、类型不对的都换成默认值，不让整个文件作废。
 */
export const settingsSchema = z.object({
  version: z.literal(1).catch(1),
  vaultPath: z.string().catch(""),
  deployRepoPath: z.string().catch(""),
  hugoProjectPath: z.string().catch(""),
  backupRootPath: z.string().catch(""),
  buildCommand: z.string().catch("hugo"),
  articleTemplate: z.string().catch(DEFAULT_ARTICLE_TEMPLATE),
  image: imageSchema.catch(() => imageSchema.parse({})),
  inboxDir: z.string().catch("收集箱"),
  vaultName: z.string().catch("Soulmate"),
  ai: aiSchema.catch(() => aiSchema.parse({})),
  legacyImported: z.boolean().catch(false),
});

export type Settings = z.output<typeof settingsSchema>;

export function defaultSettings(): Settings {
  return settingsSchema.parse({});
}

/** settings.get 的返回：设置本身（不含密钥），加上内容仓库的检查结果。 */
export interface SettingsView {
  settings: Settings;
  vault: VaultStatus;
}
