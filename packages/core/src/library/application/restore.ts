import type { ResourceDetail } from "../../contract/library.ts";

import { paths, type Copy } from "../snapshots.ts";

import { saveDoc, type VaultContext } from "../../vault/docs.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { trackedChange } from "../../vault/identities.ts";
import { conflict, WorkspaceFiles } from "../../vault/workspace.ts";

export async function restoreBody(files: WorkspaceFiles, vault: VaultContext, item: ResourceDetail, desired: Copy) {
  if (files.root !== vault.vaultRoot) conflict();
  const bytes = desired.data.get(paths(item)[0]);
  if (!bytes) conflict("所选正文已失效");
  const body = splitFile(bytes.toString("utf8")).body;
  files.check();
  const run = () => saveDoc(vault,item.path,body,item.version);
  await trackedChange(files,item.path,run,() => item.path);
}
