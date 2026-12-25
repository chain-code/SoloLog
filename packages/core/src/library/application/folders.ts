import type { CommandArgs } from "../../contract/commands.ts";
import { folderType, type ResourceFolder } from "../../contract/library.ts";
import { folded } from "../catalog/packages.ts";
import { destination } from "../catalog/records.ts";
import { resources } from "../resources.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";

const marker = "/_index.json";
const base = (type: ResourceFolder["type"]) => ".solobase/categories/" + type + "s";
export const folderKey = (type: ResourceFolder["type"], folder: string) => base(type) + "/" + folder + marker;

/** WS-07 只读取显式目录，条目贡献的隐式目录仍由树合并，无需写回旧资料。 */
export async function resourceFolders(files: WorkspaceFiles): Promise<ResourceFolder[]> {
  const result: ResourceFolder[] = [];
  for (const type of folderType.options) {
    const root = base(type);
    if (!(await files.names(root)).length) continue;
    for (const path of await files.packageFiles(root)) {
      if (!path.endsWith(marker)) continue;
      const folder = path.slice(0, -marker.length);
      const { inherited } = await destination(files, { type, folder });
      result.push({ type, folder, private: inherited });
    }
  }
  return result;
}

function folderName(parent: string, name: string): string {
  const label = name.trim();
  if (!label || label.includes("/") || folded(label) === "_index.json") invalid("请输入单级目录名称", "folder");
  const folder = relativeName(parent ? parent + "/" + label : label);
  if (folder.length > 2048) invalid("目录路径过长", "folder");
  return folder;
}

export function newFolder(paths:string[], parent:string, name:string) {
  const folder = folderName(parent, name);
  if (parent && !paths.some(path => path === parent || path.startsWith(parent + "/"))) conflict("父目录已变化，请重新选择");
  const key = folded(folder);
  if (paths.some(path => folded(path) === key || folded(path).startsWith(key + "/"))) conflict("已有同名目录");
  return folder;
}

export async function createFolder(files: WorkspaceFiles, { type, parent, name }: CommandArgs<"library.createFolder">) {
  const all = [...await resourceFolders(files), ...await resources(files, false, "catalog")];
  const paths = all.filter(row => row.type === type).map(row => row.folder);
  const folder = newFolder(paths,parent,name);
  await destination(files, { type, folder: parent });
  await files.create(folderKey(type,folder), '{"private":false}\n');
}
