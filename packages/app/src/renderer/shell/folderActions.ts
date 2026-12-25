import { shallowRef } from "vue";
import type { FolderImpact, MenuItem, ResourceFolder, TreeNode } from "@sololog/core/contract";
import { api } from "../api/index.ts";
import { inFolder } from "../stores/resourceUtils.ts";
import { useResourcesStore } from "../stores/resources.ts";
import { folderPaths, type SkillNode } from "../stores/treeUtils.ts";

export const folderRequest = shallowRef<SkillNode>();

/** 右键和行内加号一致，直接使用所点目录。 */
export async function createResourceFolder(type:ResourceFolder["type"], parent:string, name:string) {
  const catalog=useResourcesStore();
  await api.library.createFolder.mutate({ binding:catalog.binding, type, parent, name });
  if (parent) folderPaths(parent).forEach(path => catalog.reading.expanded.add("/"+path));
  await catalog.refresh();
}

/** WS-07、L-11。两种树使用同一份原生菜单，文库另外保留文章和属性。 */
export function folderMenu(docs:boolean):MenuItem[] {
  return [
    ...(docs ? [{ id:"newDoc", label:"新建文章…" }] : []),
    { id:"newSection", label:"新建子目录…" },
    { id:"sep1", label:"", separator:true },
    { id:"rename", label:"重命名…" },
    { id:"move", label:"移动到…" },
    ...(docs ? [{ id:"props", label:"属性…" }] : []),
    { id:"sep2", label:"", separator:true },
    { id:"trash", label:"删除…" },
  ];
}

export async function popup(items:MenuItem[]):Promise<string | null> {
  try {
    return await api.menu.popup.mutate({ items });
  } catch {
    return null;
  }
}

/** 复用文库的移动选择器。目录节点的 id 以斜线起始，正式路径不带前缀。 */
export function folderSections(nodes:SkillNode[]):TreeNode[] {
  return nodes.flatMap(node => node.children ? [{
    type:"section" as const, key:node.id, path:node.id.slice(1), title:node.title, children:folderSections(node.children),
  }] : []);
}

export function followFolder(current:string, from:string, to:string):string {
  if (!inFolder(current,from)) return current;
  return [to,current.slice(from.length+1)].filter(Boolean).join("/");
}

export type Removal = "keep" | "delete";

export function removalProblem(impact:FolderImpact, action:Removal) {
  if (action==="keep") return impact.keepProblem;
  if (impact.items.some(item => item.blocked)) return "请先替换或解除目录外的运行依赖。";
}
