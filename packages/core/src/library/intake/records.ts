import { z } from "zod";

import { draftSchema, type Draft } from "../../contract/workspace.ts";

import { sha256Hex } from "../../util/hash.ts";

import { resolveSource } from "../../vault/identities.ts";
import { conflict, fileRecord, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";

import { draftKey, destination, resultOf, readableItems, type Notice } from "../catalog/records.ts";

const stored = z.object({
  input: draftSchema, files: z.array(fileRecord), updated: z.number(), destination: z.string(),
}).strict();
export type DraftRecord = z.infer<typeof stored>;
export const attachmentKey = (id: string, name: string) => `inbox/${z.uuid().parse(id)}/files/${relativeName(name)}`;
export async function draftRecord(files: WorkspaceFiles, id: string) {
  const key = draftKey(id);
  const record = await files.json(key, stored);
  if (!record || record.input.id !== id) conflict("待办不存在或已处理");
  const version = sha256Hex(JSON.stringify(record));
  return { record, version };
}

export async function readDraft(files: WorkspaceFiles, id: string): Promise<Draft> {
  const { record, version } = await draftRecord(files, id);
  const source = await resolveSource(files, record.input.source);
  const { inherited } = await destination(files, record.input);
  return { ...record.input, source, version, files: record.files, inherited, updated:record.updated };
}

export async function draftsOf(files: WorkspaceFiles, report: Notice) {
  const items = await readableItems(await files.ids("inbox"), async id => {
    if (await resultOf(files, id)) conflict("同一待办有多个结果，请核对合并记录");
    const { record, version } = await draftRecord(files, id);
    const { title, type } = record.input;
    const source = await resolveSource(files, record.input.source);
    return { id, type, title, source, version, updated: record.updated, body: record.input.body, answer: record.input.answer, kind: record.input.kind };
  }, report);
  return items.sort((a, b) => b.updated - a.updated);
}

