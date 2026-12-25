import { alignLocations } from "../../vault/locations.ts";
import { randomUUID } from "node:crypto";
import { claimsKey } from "../../vault/identities.ts";
import { type Addition } from "../../vault/transaction.ts";
import { conflict, type WorkspaceFiles } from "../../vault/workspace.ts";
import { resultKey } from "../catalog/records.ts";
import { AppError } from "../../contract/errors.ts";
import type { History } from "../history/service.ts";
import { inspectFormat } from "../../vault/format.ts";
import { revise, type Originals } from "../../vault/revision.ts";
import { type Copy, reload } from "../snapshots.ts";

export async function toolAdditions(files:WorkspaceFiles,entries:Addition[]):Promise<Addition[]> {
  const after = new Map(entries.map(({key,data}) => [key,Buffer.from(data)]));
  await alignLocations(files,new Map(),after);
  return Array.from(after,([key,data]) => ({key,data}));
}

export function archiveReceipts(id:string,version:string,type:string,article?:string):Addition[] {
  const data = JSON.stringify({id,version,type,article});
  return [{ key:`${claimsKey(id)}/${randomUUID()}.json`, data }, {key:resultKey(id),data}];
}

export async function source(files: WorkspaceFiles) {
  const state = await inspectFormat(files.root);
  if (!state.sourceId) throw new AppError("not_configured",state.problem ?? "请先启用资料仓库");
  return state.sourceId;
}

export type RememberChange = (files:WorkspaceFiles,before:Originals,after:Originals)=>Promise<void>;

export async function replacePackage(files:WorkspaceFiles,journal:string,sourceId:string,
  before:Copy,data:Map<string,Buffer>,versions:History,remember?:RememberChange) {
  if ((await reload(files,before.item)).version !== before.item.version) conflict();
  const previous = new Map(before.data);
  await alignLocations(files,previous,data);
  const edits = await revise(files,journal,sourceId,previous,data);
  versions.remember(files.root,before,sourceId);
  await remember?.(files,previous,data);
  return edits;
}

