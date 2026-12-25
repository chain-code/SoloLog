import { z } from "zod";
import { aiEffort, aiModelId, AI_TOOLS, allowedCodexEffort } from "./ai.ts";
import type { VaultStatus } from "./vault.ts";

/** 图床的服务商（C-3）：现在只有阿里云 OSS */
export const IMAGE_PROVIDERS = ["aliyun-oss"] as const;
/** 地域的默认值（C-3） */
export const DEFAULT_OSS_REGION = "oss-cn-hangzhou";

/** CFG-01 只接受无凭据的 HTTPS、SSH 地址。 */
function gitUrl(address: string) {
  if (/[\s\\?#%]/.test(address)) return null;
  const normalized = address.replace(/^([\w.][\w.-]*@[\w.][\w.-]*):/, "ssh://$1/");
  if (!/^(https|ssh):\/\//.test(normalized)) return null;
  const url = URL.parse(normalized);
  if (!url?.hostname || url.hostname.startsWith("-") || url.password) return null;
  if (url.username && url.protocol !== "ssh:") return null;
  return url;
}

/** 两种协议、SSH 简写和 .git 后缀指向同仓。 */
export function repositoryId(address: string): string | null {
  const url = gitUrl(address);
  if (!url || !/^(?:[\w.][\w.-]*)?$/.test(url.username)) return null;
  const repo = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  return repo ? (url.hostname + repo).toLowerCase() : null;
}

export const remoteAddress = z.string().trim().max(4096).refine((value) => !value || repositoryId(value) !== null,
  "请填写不含密码或令牌的 HTTPS 或 SSH 仓库地址");

/** 图床（C-3，docs/architecture.md 2.4 节）；AccessKey Secret 不在这里，在 secrets.json（X-5） */
const imageHostSchema = z.object({
  provider: z.enum(IMAGE_PROVIDERS).catch("aliyun-oss"),
  accessKeyId: z.string().catch(""),
  bucket: z.string().catch(""),
  region: z.string().catch(DEFAULT_OSS_REGION),
  path: z.string().catch(""),
  domain: z.string().catch(""),
});

/** AI-03 读盘不依赖本机探测。保存和使用前还要复核当前客户端的模型清单。 */
const client = z.object({ tool: z.enum(AI_TOOLS) });
const modelChoice = client.extend({ model: aiModelId.optional() });
export const aiSettingsSchema = modelChoice
  .extend({ effort: aiEffort.optional() })
  .refine(({tool,model,effort}) => effort === undefined || (model !== undefined && (tool !== "codex" || allowedCodexEffort(effort))),
    "客户端不支持这个模型或思考强度");
const storedModel = modelChoice.catch(({input}) => client.catch({tool:"claude"}).parse(input));

/**
 * 设置文件 settings.json 的格式（docs/architecture.md 2.4 节）。
 * 每一项都带默认值：缺的、类型不对的都换成默认值，不让整个文件作废。
 */
export const settingsSchema = z.object({
  version: z.literal(1).catch(1),
  vaultPath: z.string().catch(""),
  vaultUrl: remoteAddress.catch(""),
  vaultBranch: z.string().catch(""),
  deployRepoPath: z.string().catch(""),
  deployRepoUrl: remoteAddress.catch(""),
  deployBranch: z.string().catch(""),
  hugoProjectPath: z.string().catch(""),
  buildCommand: z.string().catch("hugo"),
  imageHost: imageHostSchema.catch(() => imageHostSchema.parse({})),
  vaultName: z.string().catch("Soulmate"),
  ai: aiSettingsSchema.catch(({ input }) => storedModel.parse(input)),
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
