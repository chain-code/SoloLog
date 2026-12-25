import { z } from "zod";
import { packageType } from "../contract/resources.ts";
import type { Originals } from "./revision.ts";
import { conflict, relativeName, type WorkspaceFiles } from "./workspace.ts";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const mcpMarker = ".solobase/mcp.json";
export const mcpGovernance = z.object({ version:z.literal(1),sourceId:z.uuid() }).strict();
export const capturesDirectory = ".solobase/captures";
export const receiptKey = (key: string) => `${capturesDirectory}/${hash.parse(key)}.json`;
export const originKey = (id: string) => `.solobase/origins/${z.uuid().parse(id)}.json`;
export const origins = z.array(z.object({
  path: z.string().max(2048).transform(relativeName), version: z.string().max(128).regex(/^[\w.-]*$/),
}).strict());
export const captureRecord = z.union([
  z.object({ status:z.literal("expired") }).strict(),
  z.object({
    status:z.enum(["pending","archived"]), digest:hash, id:z.uuid(), type:z.enum(["article",...packageType.options]),
  }).strict(),
]);

/** 相同来源、登记和请求在不同检出上仍指向同一待办。采用 RFC 9562 的自定义 UUID 布局。 */
export function captureId(key: string) {
  const bytes = Buffer.from(hash.parse(key).slice(0,32),"hex");
  bytes[6] = 0x80 | (bytes[6] & 15);
  bytes[8] = 0x80 | (bytes[8] & 63);
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, "$1-$2-$3-$4-$5");
}

export async function readReceipt(files: WorkspaceFiles, key: string) {
  const record = await files.json(receiptKey(key),captureRecord);
  if (record && record.status !== "expired" && record.id !== captureId(key)) conflict("投递目标与回执不符");
  return record;
}

export async function receiptKeys(files: WorkspaceFiles) {
  return (await files.names(capturesDirectory)).map(name => {
    const key = name.slice(0,-5);
    if (!name.endsWith(".json") || !hash.safeParse(key).success) conflict("投递回执名称异常");
    return key;
  });
}

/** 收件人资料移出待办时，回执与底稿一同变更，删除后仅保留失效键。 */
export async function stageReceipt(files: WorkspaceFiles, id: string, status: "archived" | "expired", before: Originals, after: Originals) {
  const key = (await receiptKeys(files)).find(item => captureId(item) === id);
  if (!key) return false;
  const record = await readReceipt(files,key);
  const file = receiptKey(key);
  const bytes = await files.bytes(file);
  if (!record || record.status === "expired" || !bytes) conflict("投递目标已失效，请核对");
  before.set(file,bytes);
  after.set(file,Buffer.from(JSON.stringify(status === "expired" ? { status } : { ...record,status })));
  if (status === "expired") {
    const origin = await files.bytes(originKey(id));
    if (origin) before.set(originKey(id),origin);
  }
  return true;
}
