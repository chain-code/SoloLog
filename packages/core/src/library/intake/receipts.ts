import type { CaptureResult } from "../../contract/capture.ts";
import type { PackageType } from "../../contract/resources.ts";
import { sha256Hex } from "../../util/hash.ts";
import { originKey, origins, readReceipt, receiptKey, receiptKeys } from "../../vault/captureRecords.ts";
import { articleLocation } from "../../vault/identities.ts";
import { conflict, type WorkspaceFiles } from "../../vault/workspace.ts";
import { readPackage } from "../catalog/packages.ts";
import { resultOf } from "../catalog/records.ts";
import { draftRecord } from "./records.ts";

export function requestKey(sourceId: string, channel: "project" | "mcp", principal: string, requestId: string) {
  if (!principal.trim() || !requestId.trim()) conflict("缺少投递主体或请求编号");
  return sha256Hex(JSON.stringify([sourceId,channel,principal,requestId]));
}

export async function receiptStatus(files: WorkspaceFiles,key: string, digest?: string): Promise<CaptureResult> {
  const record = await readReceipt(files,key);
  if (!record) return { status:"unknown" };
  if (record.status === "expired") return { status:"expired" };
  if (digest && record.digest !== digest) conflict("同一请求编号已收取其他内容，请使用新的请求编号");
  const { type, id } = record;
  if (record.status === "pending") {
    if (await resultOf(files,id) || (await draftRecord(files,id)).record.input.type !== type) conflict("待办与回执不符");
    return { status:"pending",draftId:id };
  }
  await verifyTarget(files,type,id);
  return { status:"archived",target:{type,id} };
}

async function verifyTarget(files: WorkspaceFiles, type: "article" | PackageType, id: string) {
  if ((await resultOf(files,id))?.type !== type) conflict("归档身份与投递回执不符");
  if (type === "article") {
    if (!await articleLocation(files,id)) conflict("文章身份待核对");
  } else await readPackage(files,type,id);
}

export async function verifyCaptures(files: WorkspaceFiles, inventory: Set<string>) {
  for (const key of await receiptKeys(files)) {
    const state = await receiptStatus(files,key);
    inventory.add(receiptKey(key));
    const id = state.draftId ?? state.target?.id;
    if (id && await files.json(originKey(id),origins)) inventory.add(originKey(id));
  }
}
