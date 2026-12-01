import { z } from "zod";
import { AI_TOOLS } from "./ai.ts";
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

/** 图床的服务商（C-3）：现在只有阿里云 OSS */
export const IMAGE_PROVIDERS = ["aliyun-oss"] as const;
/** 地域的默认值（C-3） */
export const DEFAULT_OSS_REGION = "oss-cn-hangzhou";

/** 图床（C-3，docs/architecture.md 2.4 节）；AccessKey Secret 不在这里，在 secrets.json（X-5） */
const imageHostSchema = z.object({
  provider: z.enum(IMAGE_PROVIDERS).catch("aliyun-oss"),
  accessKeyId: z.string().catch(""),
  bucket: z.string().catch(""),
  region: z.string().catch(DEFAULT_OSS_REGION),
  path: z.string().catch(""),
  domain: z.string().catch(""),
});

/** AI（A-1）：用哪个命令行工具；以前的 model 这类项读到就丢掉 */
const aiSchema = z.object({
  tool: z.enum(AI_TOOLS).catch("claude"),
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
  buildCommand: z.string().catch("hugo"),
  articleTemplate: z.string().catch(DEFAULT_ARTICLE_TEMPLATE),
  imageHost: imageHostSchema.catch(() => imageHostSchema.parse({})),
  inboxDir: z.string().catch("收集箱"),
  vaultName: z.string().catch("Soulmate"),
  ai: aiSchema.catch(() => aiSchema.parse({})),
  legacyImported: z.boolean().catch(false),
});

export type Settings = z.output<typeof settingsSchema>;
/** 图床的设置（C-3）：设置窗口的表单、「测试」「从 PicGo 导入」都用这个样子，不含密钥 */
export type ImageHost = Settings["imageHost"];

/** 图床的「测试」（C-3）：能用，或者失败的原因 */
export interface ImageTestResult {
  ok: boolean;
  message: string;
}

/** 图床的密钥（C-3、X-5）：界面只知道填没填；这台电脑上不能存时给出原因 */
export interface SecretStatus {
  filled: boolean;
  unavailable: string | null;
}

export function defaultSettings(): Settings {
  return settingsSchema.parse({});
}

/** settings.get 的返回：设置本身（不含密钥），加上内容仓库的检查结果。 */
export interface SettingsView {
  settings: Settings;
  vault: VaultStatus;
}
