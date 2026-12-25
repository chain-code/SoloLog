import { packagePath, storedPath } from "../vault/locations.ts";
import { bookmarkKey, readBookmark } from "./bookmarks/service.ts";

import type { ResourceDetail } from "../contract/library.ts";
import { packageType } from "../contract/resources.ts";

import { pkgDir, pkgMeta, readPackage } from "./catalog/packages.ts";

import type { Originals } from "../vault/revision.ts";
import { conflict, relativeName, type WorkspaceFiles } from "../vault/workspace.ts";

export interface Copy { item: ResourceDetail; data: Originals }

export function paths(item: ResourceDetail) {
  if (item.type === "article") return ["docs/" + item.path];
  if (item.type === "bookmark") return [bookmarkKey(item.id)];
  return [pkgMeta(item.type,item.id),pkgDir(item.type,item.id)];
}

export async function capture(files: WorkspaceFiles, item: ResourceDetail): Promise<Copy> {
  const [key,dir] = paths(item);
  const current = item.type==="bookmark" ? await storedPath(files,"bookmarks",item.id) : key;
  const manifest = await files.bytes(current);
  if (!manifest) conflict("缺少资料原件");
  const data: Originals = new Map([[key,manifest]]);
  const location = dir && await packagePath(files,dir);
  for (const info of item.files) {
    const name = dir + "/" + relativeName(info.path);
    const fault = item.damaged?.find(entry=>entry.path===info.path);
    const actual = fault ? fault.actual : info;
    if (actual) data.set(name,await files.verified(location + "/" + relativeName(info.path),actual));
  }
  return { item,data };
}

export async function reload(files: WorkspaceFiles, item: ResourceDetail) {
  if (item.type === "bookmark") return readBookmark(files,item.id);
  return readPackage(files,packageType.parse(item.type),item.id,item.damaged ? "read" : "verify");
}

