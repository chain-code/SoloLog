import { z } from "zod";
import { resourceType } from "../contract/resources.ts";
import { sha256Hex, versionOf } from "../util/hash.ts";
import { articleKey } from "./identities.ts";
import { conflict, type WorkspaceFiles } from "./workspace.ts";

const owner = z.object({type:resourceType,routes:z.array(z.string().min(1)).min(1)}).strict();
export type RouteOwner = z.infer<typeof owner>;
export const routeKey = (id:string) => `.solobase/routes/${z.uuid().parse(id)}.json`;

export async function publicRoutes(files:WorkspaceFiles) {
  const all = new Map<string,RouteOwner>();
  for (const id of await files.ids(".solobase/routes",".json")) {
    const record = await files.json(routeKey(id),owner);
    if (!record) conflict("缺少地址归属 " + id);
    all.set(id,record);
  }
  return all;
}

// 首次确认前没有写入。用同一资料源、相对位置和版本生成可复核的 UUIDv8，之后由既有身份机制跟随移动。
export function proposedId(sourceId:string,path:string,version:string) {
  const hash = sha256Hex(JSON.stringify([sourceId,path,version]));
  return [hash.slice(0,8),hash.slice(8,12),"8"+hash.slice(13,16),"8"+hash.slice(17,20),hash.slice(20,32)].join("-");
}

export async function registerPage(files:WorkspaceFiles,id:string,path:string,version:string) {
  const key = articleKey(id);
  const bytes = await files.bytes("docs/"+path);
  if (!bytes || versionOf(bytes)!==version) conflict("文章版本已变化 " + path);
  if (!await files.bytes(key)) await files.create(key,JSON.stringify({path,version}));
}

export async function saveRoutes(files:WorkspaceFiles,owners:Map<string,RouteOwner>) {
  for (const [id,next] of owners) {
    const key = routeKey(id);
    const prior = await files.json(key,owner);
    if (!prior) await files.create(key,JSON.stringify(next));
    else if (prior.routes.length !== next.routes.length) await files.replace(key,next);
  }
}
