import { parse } from "yaml";
import { z } from "zod";
import { cleanName } from "../contract/names.ts";
import { sha256Hex } from "../util/hash.ts";
import type { Originals } from "./revision.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "./workspace.ts";

type Area = "tools" | "bookmarks";
export const locationSchema = z.object({id:z.uuid(),path:z.string(), revision:z.string().length(64)}).strict();
const fold = (name:string) => name.normalize("NFC").toLowerCase();
export const locationKey = (area:Area,id:string) => `.solobase/locations/${area}/${z.uuid().parse(id)}.json`;

export function readablePath(area:Area,folder:string,title:string) {
  const name = cleanName(title);
  if (!name) invalid("请填写可作为文件名的名称","title");
  const leaf = !folder && z.uuid().safeParse(name).success ? "_" + name : name;
  return area + "/" + relativeName((folder ? folder + "/" : "") + leaf + (area==="bookmarks"?".json":""));
}

export async function storedPath(files:WorkspaceFiles, area:Area, id:string) {
  const saved = await files.json(locationKey(area,id),locationSchema);
  if (!saved) return area + "/" + id + (area==="bookmarks"?".json":"");
  if (saved.id!==id) conflict("身份索引与资源标识不一致");
  if (!saved.path.startsWith(area+"/")) conflict("资料路径不属于当前库");
  return relativeName(saved.path);
}

export async function packagePath(files:WorkspaceFiles,logical:string) {
  const [area,id] = logical.split("/");
  return area === "tools" ? storedPath(files,area,id) : logical;
}

export async function bookmarkIds(files:WorkspaceFiles) {
  const old = (await files.names("bookmarks")).filter(name => name.endsWith(".json"))
    .map(name=>name.slice(0,-5)).filter(id=>z.uuid().safeParse(id).success);
  const named = await files.ids(".solobase/locations/bookmarks",".json");
  const ids = [...old,...named];
  if (new Set(ids).size !== ids.length) conflict("收藏存在两份原件，请核对");
  return ids.sort();
}

interface Entry { area:Area; id:string; logical:string; meta:string }

function entries(keys:Set<string>) {
  const result:Entry[]=[];
  for(const meta of keys) {
    const match=/^(bookmarks|\.solobase\/tools)\/([^/]+)\.json$/.exec(meta);
    if (!match) continue;
    const id=z.uuid().parse(match[2]);
    if(match[1]==="bookmarks") result.push({area:"bookmarks",id,logical:meta,meta});
    else result.push({area:"tools",id,logical:"tools/"+id,meta});
  }
  return result;
}

function target(entry:Entry,after:Originals) {
  const metadata=after.get(entry.meta);
  if (!metadata) return;
  const {folder,bookmark}=JSON.parse(metadata.toString());
  if(entry.area==="bookmarks") return {path:readablePath(entry.area,folder,bookmark.title || bookmark.name),revision:sha256Hex(metadata)};
  const definition=after.get(entry.logical+"/tool.yaml");
  if (!definition) conflict("工具包缺少 tool.yaml");
  const {title}=parse(definition.toString());
  return {path:readablePath(entry.area,folder,title),revision:sha256Hex(definition)};
}

function relocate(data:Originals,logical:string,physical:string) {
  if (logical===physical) return;
  for (const [key,bytes] of [...data]) {
    if (key!==logical && !key.startsWith(logical+"/")) continue;
    const address=physical+key.slice(logical.length);
    if (data.has(address)) conflict("目标名称重复，请核对 "+address);
    data.delete(key);
    data.set(address,bytes);
  }
}

async function available(files:WorkspaceFiles,area:Area,path:string) {
  if (area==="bookmarks") {
    if (await files.bytes(path)) conflict("同名收藏已存在");
    return;
  }
  if ((await files.names(path)).length) conflict("工具目录已存在");
  let parent:string = area;
  for (const part of path.split("/").slice(1,-1)) {
    parent += "/" + part;
    if (await files.bytes(parent+"/tool.yaml")) conflict("不能在另一个工具包中创建工具");
  }
}

function reserve(seen:Set<string>,path:string) {
  const key=fold(path);
  if (seen.has(key)) conflict("整理后的文件名重复，请修改名称");
  if (Array.from(seen).some(other => key.startsWith(other+"/") || other.startsWith(key+"/"))) {
    conflict("工具包或收藏文件不能兼作分类目录");
  }
  seen.add(key);
}

/** 逻辑键用于历史和业务编辑。写入前将同一次变更的原件、目标和身份索引转成实际相对路径。 */
export async function alignLocations(files:WorkspaceFiles,before:Originals,after:Originals) {
  const seen=new Set<string>();
  for(const entry of entries(new Set([...before.keys(),...after.keys()]))) {
    const {area,id,logical,meta}=entry;
    const index=locationKey(area,id);
    const original=await files.bytes(index);
    if (original && !before.has(meta)) conflict("资料标识已被占用");
    const from=await storedPath(files,area,id);
    const next=target(entry,after);
    if(original) before.set(index,original);
    relocate(before,logical,from);
    if(!next) continue;
    reserve(seen,next.path);
    if (from!==next.path) await available(files,area,next.path);
    relocate(after,logical,next.path);
    after.set(index,Buffer.from(JSON.stringify({id,...next})+"\n"));
  }
}
