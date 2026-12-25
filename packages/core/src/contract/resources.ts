import { z } from "zod";

export const packageType = z.enum(["tool", "skill", "agent", "workflow"]);

/** WS-07 两端不依赖系统语言或本机排序。标题相同保留原顺序。 */
export function compareReadingTitles(left:string, right:string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  return Number(a > b) - Number(a < b);
}
export const resourceType = z.enum(["article", "bookmark", ...packageType.options]);
export const packageId = z.uuid();
export const resourceRef = z.object({
  type: resourceType, id: z.string().min(1).max(2053),
}).strict();

export function validWebAddress(value: string) {
  const url = URL.parse(value);
  return !!url && /^https?:$/.test(url.protocol) && !url.username && !url.password;
}

/** RES-07 仓库首页是身份来源，展示名可单独修改。 */
export function repositoryName(url: string) {
  const name = /^https?:\/\/github\.com\/([\w-]+\/[\w.-]+)\/?$/i.exec(url.trim())?.[1].replace(/\.git$/i, "");
  return name && !/\/\.*$/.test(name) ? name : undefined;
}

export function cardAddress(value: string) {
  return repositoryName(value)?.toLowerCase() ?? URL.parse(value)?.href;
}

export const toolSchema = z.object({
  kind: z.enum(["url", "file"]), purpose: z.string(), url: z.string(), platform: z.string(),
  version: z.string(), usage: z.string(), output: z.string(),
  sourceUrl: z.string().refine(validWebAddress, "工具来源必须是不含凭据的 HTTP(S) 网址").optional(),
}).strict();

export const agentSchema = z.object({
  role: z.string(), instructions: z.string(), permissions: z.array(z.enum(["read", "write", "network", "execute"])),
  dependencies: z.array(resourceRef), example: z.string(),
}).strict();

export const workflowSchema = z.object({
  goal: z.string(), input: z.string(),
  steps: z.array(z.object({ executor: resourceRef.nullable(), action: z.string(), output: z.string() }).strict()),
}).strict();

export const bookmarkSchema = z.object({
  kind: z.literal("link").optional(), title: z.string().trim().min(1).max(200).optional(),
  repoId: z.number().int().positive().nullable(), name: z.string(), url: z.string(), description: z.string(),
  stars: z.number().int().nonnegative(), forks: z.number().int().nonnegative(), language: z.string(),
  license: z.string(), pushedAt: z.string(), fetchedAt: z.string(), note: z.string(),
}).strict();

export type ResourceType = z.infer<typeof resourceType>;
export type ResourceRef = z.infer<typeof resourceRef>;
export type PackageType = z.infer<typeof packageType>;
export type ToolFields = z.infer<typeof toolSchema>;
export type AgentFields = z.infer<typeof agentSchema>;
export type WorkflowFields = z.infer<typeof workflowSchema>;
export type Bookmark = z.infer<typeof bookmarkSchema>;
/** CAP-01 仅供桌面能力库展示。原件、执行定义和公开字段维持原名。 */
export const abilityInfoSchema=z.object({
  title:z.string().trim().min(1).max(200),
  description:z.string().trim(),
}).strict();
export interface ResourceSummary extends ResourceRef {
  abilityInfo?: z.infer<typeof abilityInfoSchema>;
  title: string;
  description: string;
  folder: string;
  path: string;
  private: boolean;
  inherited: boolean;
  version: string;
  fileNames: string[];
  executionFiles?: string[];
  directories?: string[];
  missing: string[];
  bookmark?: Bookmark;
  tool?: ToolFields;
  fileSize?: number;
  added?: number;
}

export function searchResources(items: ResourceSummary[], query: string, type?: ResourceType): ResourceSummary[] {
  const term = query.trim().normalize("NFC").toLowerCase();
  return items.filter(item => {
    if (type && item.type !== type) return false;
    const fields = [item.title, item.description, item.bookmark?.url, item.tool?.url];
    if (type) fields.push(item.folder, item.path, ...item.fileNames);
    return fields.some(text => text?.normalize("NFC").toLowerCase().includes(term));
  });
}

export const resourceKey = ({ type, id }: ResourceRef) => type + ":" + id;
export const same = (a: ResourceRef,b: ResourceRef) => a.type === b.type && a.id === b.id;
export const reference = ({ type,id }: ResourceRef): ResourceRef => ({ type,id });
