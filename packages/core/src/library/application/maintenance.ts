import { editFiles, renameAbility } from "./abilityFiles.ts";
import type { Copy } from "../snapshots.ts";

import { bookmarkKey, bookmarks, checkTitle, duplicateOf, identity, readingLink } from "../bookmarks/service.ts";
import type { CommandArgs } from "../../contract/commands.ts";
import type { ResourceDetail } from "../../contract/library.ts";
import { bookmarkSchema, packageType, type Bookmark, same } from "../../contract/resources.ts";
import { draftSchema, type DraftInput } from "../../contract/workspace.ts";
import { retired } from "../catalog/retired.ts";
import { checkName, nativeFile, packagePlan, pkgDir, pkgMeta } from "../catalog/packages.ts";
import { destination } from "../catalog/records.ts";
import { projectSkill } from "../catalog/skill.ts";
import type { Originals } from "../../vault/revision.ts";
import { conflict, fileInfo, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";

type Update = CommandArgs<"library.update">;

async function visibility(files: WorkspaceFiles, item: ResourceDetail, folder: string, own: boolean, confirmed?: boolean) {
  const target = await destination(files,{ type:item.type,folder });
  if ((item.private || item.inherited) && !own && !target.inherited && !confirmed) {
    invalid("此项将新增到可公开范围，请先确认", "confirmPublic");
  }
}

function changingDamage(item: ResourceDetail,input: Update,path: string) {
  if (!item.damaged?.some(entry=>entry.path === path)) return false;
  if (input.attachments?.some(entry=>entry.path === path) || input.removeFiles?.includes(path)) return true;
  invalid("请先替换损坏或缺少的原件：" + path);
}

// 只允许通过文件编辑器修改执行入口。旧详情仍可维护权限、依赖和示例。
function protectEntries({executionFiles=[]}:ResourceDetail,{fileChange,removeFiles=[],attachments=[]}:Update){
  const replaced=new Set(removeFiles.concat(attachments.map(file=>file.path)));
  if(executionFiles.some(path=>replaced.has(path)))invalid("请在能力库中编辑必需入口");
  if(fileChange?.action!=="remove")return;
  const removed=fileChange.path;
  if(executionFiles.some(path=>path===removed||path.startsWith(removed+"/")))invalid("不能删除必需入口");
}

function parts(copy: Copy, input: Update, draft:DraftInput, dirs:Set<string>) {
  const { item, data } = copy;
  protectEntries(item,input);
  const type = packageType.parse(item.type);
  const dir = pkgDir(type,item.id) + "/";
  const parts = new Map<string,{ purpose: string; bytes: Buffer }>();
  for (const info of item.files) {
    if (nativeFile(type,info.path) || changingDamage(item,input,info.path)) continue;
    const bytes = data.get(dir + info.path);
    if (!bytes) conflict("无法取得原件：" + info.path);
    parts.set(info.path,{ purpose: info.purpose,bytes });
  }
  removeAttachments(item,input,parts);
  addAttachments(input,parts);
  if(input.fileChange)editFiles(parts,dirs,draft,input.fileChange);
  if(input.title && input.title!==draft.title && item.type!=="tool")renameAbility(draft,input.title,parts,dirs);
  return [...parts].map(([key,{ purpose,bytes }]) => ({ info:fileInfo(key,purpose,bytes), key,data:bytes }));
}

function removeAttachments(item:ResourceDetail, input: Update, parts: Map<string,{ purpose: string; bytes: Buffer }>) {
  for (const name of input.removeFiles ?? []) {
    if (!parts.delete(name) && !item.damaged?.some(entry=>entry.path===name)) invalid("未找到要移除的附件：" + name);
  }
}

function addAttachments(input: Update, parts: Map<string,{ purpose: string; bytes: Buffer }>) {
  const added = new Set<string>();
  for (const { path,purpose,base64 } of input.attachments ?? []) {
    if (added.has(path)) invalid("同一路径不能重复替换");
    added.add(relativeName(path));
    parts.set(path,{ purpose,bytes: Buffer.from(base64,"base64") });
  }
}

async function pack(files: WorkspaceFiles, item: ResourceDetail, input: Update, copy: Copy) {
  const draft: DraftInput = draftSchema.parse(input.draft ?? copy.item.draft);
  if (!same(draft,item)) invalid("不能更换资源身份");
  draft.source = item.draft?.source;
  draft.folder = input.folder ?? draft.folder;
  draft.private = input.private ?? draft.private;
  await visibility(files,item,draft.folder,draft.private,input.confirmPublic);
  const dirs=new Set(copy.item.directories);
  const attachments = parts(copy,input,draft,dirs);
  const card = item.type === "tool" ? { added:item.added, note:input.note ?? item.note }
    : originalSkill(copy.item,draft,attachments.map(part=>part.key));
  const abilityInfo=copy.item.abilityInfo;
  await checkName(files,draft,item,abilityInfo);
  const plan = packagePlan(draft,attachments.map(entry => entry.info),attachments,{...card, abilityInfo, directories:dirs.size?[...dirs]:undefined});
  return new Map(plan.map(entry => [entry.key,Buffer.from(entry.data)]));
}

function previousSkillTitle(saved:ResourceDetail){
  const body=saved.draft?.body;
  return body&&projectSkill(body,saved.fileNames,saved.title).title;
}

function originalSkill(saved:ResourceDetail,draft:DraftInput,paths:string[]) {
  if (saved.type!=="skill" || !draft.body) return;
  const parsed=projectSkill(draft.body,paths,saved.title);
  // 文件头的 name 是客户端标识。重命名目录后，正文编辑沿用显示名。
  const previous=previousSkillTitle(saved);
  const rename=draft.title!==saved.title || parsed.title===previous || parsed.title===saved.id;
  Object.assign(draft,parsed,{title:rename?draft.title:parsed.title});
  if (!draftSchema.shape.title.safeParse(draft.title).success) invalid("请缩短 Skill 名称","body");
  if (draft.body) return {original:draft.title};
}

export async function propose(files: WorkspaceFiles, item: ResourceDetail, input: Update, copy: Copy, replacement?: Bookmark) {
  if(input.abilityInfo){
    if(!item.draft || item.type==="tool")invalid("请选择能力库原件");
    await checkName(files,item.draft,item,input.abilityInfo);
    // 中文展示信息单独改清单，保留原有文件的全部字节和路径。
    const data=new Map(copy.data);
    const key=pkgMeta(packageType.parse(item.type),item.id);
    const meta=JSON.parse(data.get(key)!.toString("utf8"));
    data.set(key,Buffer.from(JSON.stringify({...meta,abilityInfo:input.abilityInfo})));
    return data;
  }
  if (item.type === "article") invalid("文章沿用知识库编辑");
  if (item.type !== "bookmark") return pack(files,item,input,copy);
  return bookmarkPlan(files,item,input,replacement ?? copy.item.bookmark);
}

function sameIdentity(current: Bookmark, saved: Bookmark) {
  if (current.kind !== saved.kind) return false;
  if (current.kind === "link") return true;
  if (current.repoId === null) return identity(current) === identity(saved);
  return current.repoId === saved.repoId;
}

function updatedBookmark(saved:Bookmark, input:Update) {
  const bookmark = { ...saved, title:input.title ?? saved.title, note:input.note ?? saved.note,
    description:input.description ?? saved.description };
  if (input.url !== undefined && input.url !== saved.url) {
    const next = readingLink(input.url);
    if (saved.kind !== "link" || next.name === "github.com") invalid("不能更换收藏的仓库身份","url");
    Object.assign(bookmark,next);
  }
  return bookmarkSchema.parse(bookmark);
}

async function bookmarkPlan(files: WorkspaceFiles, item: ResourceDetail,input: Update,saved?: Bookmark) {
  if (!item.bookmark || !saved || !sameIdentity(item.bookmark,saved)) conflict("收藏的仓库身份不匹配");
  const folder = input.folder ?? item.folder;
  const own = input.private ?? item.private;
  await visibility(files,item,folder,own,input.confirmPublic);
  const bookmark = updatedBookmark(saved,input);
  const others = (await bookmarks(files)).filter(row=>row.id!==item.id);
  if (duplicateOf(others,bookmark)) conflict("重复的收藏身份，请核对");
  checkTitle(others,bookmark,folder);
  return new Map([[bookmarkKey(item.id),Buffer.from(JSON.stringify({ folder,private:own,bookmark,added:item.added }))]]);
}

export function removal(item: ResourceDetail): Originals {
  if (item.type === "article") invalid("请在知识库删除文章");
  return new Map([[retired(item.id),Buffer.from(JSON.stringify({ type: item.type }))]]);
}
