import { z } from "zod";
import { AI_TOOLS } from "./ai.ts";

export const MEMORY_TYPES = { world:"事实", experience:"经历", observation:"自动归纳" } as const;
export type MemoryType = keyof typeof MEMORY_TYPES;
export const memoryType = z.enum(Object.keys(MEMORY_TYPES) as MemoryType[]);
export const MEMORY_PAGE_SIZE = 10;
export const HINDSIGHT_VERSION = "1.4.1";
export const HINDSIGHT_IMAGE = "images.hindsight.ai/hindsight";
const port = z.int().min(1024).max(65535);
const modelId=z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9./:_-]{0,127}$/);
const deploy = z.object({
  name:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/),
  api:port, console:port, automatic:z.boolean(),
  model:modelId,
}).strict().refine(value=>value.api!==value.console,"两个端口不能相同");
const instance = z.hash("sha256");
/** 主进程与表单共用目标校验。只对本机 Ollama 允许 HTTP。 */
export function modelEndpoint(value:string) {
  const input=value.trim();
  if(!/^https?:\/\/[^/]/i.test(input) || /[\\?#@\s]/.test(input)) return null;
  const url=URL.parse(input);
  if(!url) return null;
  const local=["host.docker.internal","localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if(url.protocol!=="https:" && !local) return null;
  if(local) url.hostname="host.docker.internal";
  const base=url.origin+(url.pathname.replace(/\/+$/,"") || "/v1");
  return {local,base,host:url.host};
}
const url=z.string().trim().max(1024).refine(value=>!!modelEndpoint(value),"请核对模型服务地址");
const id=z.union([z.literal("ollama"),z.uuid()]);
const modelTarget=z.object({instance,id:id.optional(),url,token:z.string().trim().regex(/^[!-~]{1,4096}$/).optional()}).strict();
export const memoryProfile=z.object({id,url,name:z.string().trim().min(1).max(24),model:modelId});
const segment = z.string().min(1).max(512).refine(s=>s!=="." && s!==".." && !/[/\\?#]/.test(s));
const projectId = z.uuid().optional();
const scope = z.object({ instance, projectId, bank:segment }).strict();
const item = scope.extend({id:segment});
const source = z.enum(AI_TOOLS).optional();
const repo = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/);
const target = z.object({repo, digest:z.hash("sha256")}).strict();
const version = z.string().regex(/^\d+\.\d+\.\d+$/);

export const memoryInputs = {
  "memory.banks": z.object({instance,projectId}).strict(),
  "memory.list": scope.extend({
    page:z.int().positive().default(1), q:z.string().trim().max(500).default(""),
    state:z.enum(["valid","invalidated","all"]).default("valid"),
    time:z.enum(["mentioned_at","created_at"]).default("mentioned_at"),
    type:memoryType.optional(), source,
  }),
  "memory.detail": item,
  "memory.save": item.extend({text:z.string().trim().min(1),original:z.string(),edited:z.string()}),
  "memory.command":deploy,
  "memory.deploy": deploy,
  "memory.bind": z.object({instance}).strict(),
  "memory.models":modelTarget,
  "memory.testModel":modelTarget.extend({name:memoryProfile.shape.name,model:modelId}),
  "memory.applyModel":z.object({instance,ticket:z.uuid(),confirmed:z.literal(true)}).strict(),
  "memory.manage":z.object({instance, action:z.enum(["start","stop","restart","auto","manual","unbind"])}).strict(),
  "memory.upgrade":z.object({instance,version,confirmed:z.literal(true)}).strict(),
  "memory.backup":z.object({instance,confirmed:z.literal(true)}).strict(),
  "memory.preview":target,
  "memory.push":target.extend({head:z.hash("sha1"),confirmed:z.literal(true)}),
};
export type MemoryDeploy = z.infer<typeof deploy>;
export interface MemoryItem {
  id:string;
  text:string;
  type:MemoryType;
  context:string;
  source:string;
  time:string;
  edited:string;
  invalid:boolean;
  reason:string;
  document:string;
  sources:{id:string;text:string}[];
  excerpt?:string;
}
export interface MemoryHost {
  instance:string;
  name:string;
  image:string;
  volume:string;
  api:number;
  console:number;
  running:boolean;
  automatic:boolean;
}
export interface MemoryProgress { stage:string; busy:boolean }
export interface MemoryBackup { digest:string; size:number; at:string; version:string; file:string }
