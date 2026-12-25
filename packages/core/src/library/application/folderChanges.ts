import type { CommandArgs } from "../../contract/commands.ts";
import type { FolderImpact, RemovalImpact, ResourceDetail } from "../../contract/library.ts";
import { folded } from "../catalog/packages.ts";
import { destination } from "../catalog/records.ts";
import { resources } from "../resources.ts";
import { sha256Hex } from "../../util/hash.ts";
import { stageReceipt } from "../../vault/captureRecords.ts";
import { alignLocations } from "../../vault/locations.ts";
import { revise, type Originals } from "../../vault/revision.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { folderKey, newFolder, resourceFolders } from "./folders.ts";
import { capture, paths, reload } from "../snapshots.ts";
import { removal } from "./maintenance.ts";
import type { RememberChange } from "./changes.ts";

type Selection = CommandArgs<"library.folderImpact">;
type Change = CommandArgs<"library.changeFolder">;
type Impact = (item:ResourceDetail) => Promise<Omit<RemovalImpact,"token">>;
export type ImpactReader = (files:WorkspaceFiles,all:ResourceDetail[]) => Promise<Impact>;
type Branch = Awaited<ReturnType<typeof branch>>;
type Edits = { before:Originals; after:Originals };

const inside = (path:string,root:string) => path === root || path.startsWith(root + "/");
const parent = (path:string) => path.split("/").slice(0,-1).join("/");
const join = (base:string,name:string) => [base,name].filter(Boolean).join("/");

function prefixes(path:string) {
  return path.split("/").map((_,i,parts) => parts.slice(0,i+1).join("/"));
}

/** WS-07 与目录树一样，显式空目录和由资源路径推导的每一级都可选。 */
async function branch(files:WorkspaceFiles,{ type,folder }:Selection) {
  relativeName(folder);
  const all = await resources(files,true);
  const rows = all.filter(item => item.type === type);
  const explicit = (await resourceFolders(files)).filter(item => item.type === type);
  const paths = [...rows,...explicit].map(item => item.folder);
  const directories = new Set(paths.flatMap(prefixes));
  if (!directories.has(folder)) conflict("目录已变化，请重新选择");
  const descendants = [...directories].filter(path => path.startsWith(folder+"/"));
  const children = descendants.filter(path => parent(path) === folder);
  const members = rows.filter(row => inside(row.folder,folder));
  const markers:Originals = new Map();
  for (const marker of explicit.filter(row => inside(row.folder,folder))) {
    const bytes = await files.bytes(folderKey(type,marker.folder));
    if (!bytes) conflict();
    markers.set(marker.folder,bytes);
  }
  const restriction = await destination(files,{ type,folder });
  return { all,rows,paths,folder,type,members,markers,children,descendants,restriction };
}

function keepProblem({folder,children,paths,rows,members}:Branch) {
  const up = parent(folder);
  const existing = new Set(paths.flatMap(prefixes).map(folded));
  for (const child of children) {
    const target = join(up,child.slice(folder.length+1));
    if (existing.has(folded(target))) return "上级已有同名目录：" + target;
  }
  const names = new Set(rows.filter(item => folded(item.folder) === folded(up)).map(item => folded(item.title)));
  for (const item of members) {
    if (item.folder === folder && names.has(folded(item.title))) return "上级已有同名资料：" + item.title;
  }
}

async function preview(files:WorkspaceFiles,tree:Branch,inspect:ImpactReader):Promise<FolderImpact> {
  const { type,folder,all,members,descendants,markers,restriction } = tree;
  const items:FolderImpact["items"] = [];
  if (members.length) {
    const read = await inspect(files,all);
    for (const item of members) items.push({ title:item.title,...await read(item) });
  }
  const versions = members.map(item => [item.id,item.version]);
  const problem = keepProblem(tree);
  const version = sha256Hex(JSON.stringify([type,folder,restriction.hash,[...markers],versions,items,problem]));
  return { resources:members.length, folders:descendants.length, version, items, keepProblem:problem,
    hasContent:Boolean(members.length || descendants.length) };
}

export async function folderImpact(files:WorkspaceFiles,input:Selection,inspect:ImpactReader) {
  return preview(files,await branch(files,input),inspect);
}

async function targetFolder(files:WorkspaceFiles,tree:Branch,input:Change,inspect:ImpactReader) {
  const { paths,folder } = tree;
  // 同一份权限标记在不区分大小写的磁盘上可能也约束另一条逻辑路径。
  if (paths.some(path => !inside(path,folder) && inside(folded(path),folded(folder)))) {
    conflict("目录路径存在大小写或规范化重名，请先核对");
  }
  if (input.action === "rename") return newFolder(paths,parent(folder),input.name);
  if (input.action === "move") {
    if (inside(folded(input.parent),folded(folder))) invalid("不能移入自身或下级目录","parent");
    return newFolder(paths,input.parent,folder.slice(folder.lastIndexOf("/")+1));
  }
  confirmRemoval(await preview(files,tree,inspect),input);
  return parent(folder);
}

function confirmRemoval(check:FolderImpact,input:Extract<Change,{ version:string }>) {
  if (!input.confirmed || check.version !== input.version) conflict("目录或影响已变化，请重新确认");
  if (input.action === "keep" && check.keepProblem) conflict(check.keepProblem);
  if (input.action === "delete" && check.items.some(item => item.blocked)) conflict("存在运行依赖，不能连同内容删除");
}

function relocate(path:string,from:string,to:string) {
  const result = join(to,path.slice(from.length+1));
  if (result.length > 2048) invalid("目录路径过长","folder");
  return result;
}

async function relocateItem(files:WorkspaceFiles,edits:Edits,item:ResourceDetail,folder:string,protect:boolean) {
  const [key] = paths(item);
  if (item.type === "tool" || item.type === "bookmark") {
    for (const [part,bytes] of (await capture(files,item)).data) {
      edits.before.set(part,bytes);
      edits.after.set(part,bytes);
    }
  }
  const bytes = edits.before.has(key) ? edits.before.get(key) : await files.bytes(key);
  if (!bytes) conflict();
  const next = { ...JSON.parse(bytes.toString("utf8")),folder,private:item.private || protect };
  edits.before.set(key,bytes);
  edits.after.set(key,Buffer.from(JSON.stringify(next)));
}

async function removeItem(files:WorkspaceFiles,edits:Edits,item:ResourceDetail) {
  for (const [key,bytes] of (await capture(files,item)).data) edits.before.set(key,bytes);
  for (const [key,bytes] of removal(item)) edits.after.set(key,bytes);
  await stageReceipt(files,item.id,"expired",edits.before,edits.after);
}

function stageMarkers(edits:Edits,tree:Branch,to:string,action:Change["action"],protect:boolean) {
  const { type,folder,children,markers } = tree;
  for (const [path,bytes] of markers) {
    edits.before.set(folderKey(type,path),bytes);
    if (action === "delete" || (action === "keep" && path === folder)) continue;
    edits.after.set(folderKey(type,relocate(path,folder,to)),bytes);
  }
  if (!protect) return;
  // 移出私有祖先只补最上层标记，直属条目在上提时才需要写自身私有。
  for (const path of action === "keep" ? children : [folder]) {
    edits.after.set(folderKey(type,relocate(path,folder,to)),Buffer.from('{"private":true}\n'));
  }
}

function keepParent(edits:Edits,tree:Branch,to:string) {
  const up = parent(tree.folder);
  if (!up || inside(to,up)) return;
  if (tree.paths.some(path => inside(path,up) && !inside(path,tree.folder))) return;
  edits.after.set(folderKey(tree.type,up),Buffer.from('{"private":false}\n'));
}

async function stageItems(files:WorkspaceFiles,edits:Edits,tree:Branch,input:Change,folder:string,protect:boolean) {
  for (const item of tree.members) {
    if (input.action === "delete") await removeItem(files,edits,item);
    else {
      const direct = input.action === "keep" && item.folder === tree.folder;
      await relocateItem(files,edits,item,relocate(item.folder,tree.folder,folder),protect && direct);
    }
    if ((await reload(files,item)).version !== item.version) conflict();
  }
}

/** RES-09 仅生成受管文件的条件变更。所有资源与目录验证完毕才提交一次。 */
export async function changeFolder(files:WorkspaceFiles,journal:string,sourceId:string,input:Change,inspect:ImpactReader,remember?:RememberChange) {
  const tree = await branch(files,input);
  const folder = await targetFolder(files,tree,input,inspect);
  const target = await destination(files,{type:input.type,folder});
  const protect = input.action !== "delete" && tree.restriction.inherited && !target.inherited;
  const edits:Edits = { before:new Map(),after:new Map() };
  stageMarkers(edits,tree,folder,input.action,protect);
  keepParent(edits,tree,input.action === "delete" ? "" : folder);
  await stageItems(files,edits,tree,input,folder,protect);
  await alignLocations(files,edits.before,edits.after);
  await revise(files,journal,sourceId,edits.before,edits.after);
  await remember?.(files,edits.before,edits.after);
  return { folder };
}
