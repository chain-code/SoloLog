import { z } from "zod";
import { isAppError } from "../../contract/errors.ts";
import { abilityInfoSchema, packageType, type ResourceType } from "../../contract/resources.ts";
import { sourceSchema, type SkillDetail, type SkillFile } from "../../contract/workspace.ts";
import { parseSkill, projectSkill } from "./skill.ts";
import { sha256Hex } from "../../util/hash.ts";
import { isTrue, parseFrontMatterInner } from "../../vault/frontMatter.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { claimsKey, resolveSource } from "../../vault/identities.ts";
import { conflict, fileInfo, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";

const skillMeta = z.object({
  abilityInfo:abilityInfoSchema.optional(),
  directories:z.array(z.string()).optional(),
  original: z.string().optional(),
  folder: z.string(), private: z.boolean(), source: sourceSchema.optional(),
  files: z.array(z.object({ path: z.string(), purpose: z.string() }).strict()),
}).strict();
const closed = z.object({
  version: z.string(), type: z.enum(["article", ...packageType.options, "discarded"]), id: z.uuid(),
  article: z.string().optional(),
}).strict();

export const draftKey = (id: string) => `inbox/${z.uuid().parse(id)}/draft.json`;
export const resultKey = (id: string) => `.solobase/archive/${z.uuid().parse(id)}.json`;
export const metaKey = (id: string) => `.solobase/skills/${z.uuid().parse(id)}.json`;
export const packageKey = (id: string, name: string) => `skills/${z.uuid().parse(id)}/${relativeName(name)}`;

// 离线副本分别归档，Git 可能自动保留其中一份同名回执。独立凭证不能被同名合并掩盖。
export async function resultOf(files: WorkspaceFiles, id: string) {
  const result = await files.json(resultKey(id), closed);
  const attempts = await files.ids(claimsKey(id), ".json");
  if (!result && !attempts.length) return;
  if (attempts.length !== 1 || result?.id !== id) conflict("待办有多个结果或凭证缺失，请核对");
  if (await files.bytes(draftKey(id))) conflict("同一待办有多个结果，请核对合并记录");
  const claim = await files.json(`${claimsKey(id)}/${attempts[0]}.json`, closed);
  if (JSON.stringify(claim) !== JSON.stringify(result)) conflict("归档凭证与结果不符，请核对");
  return result;
}

export async function verifyResults(files: WorkspaceFiles) {
  const keys = new Set([...await files.ids(".solobase/claims"), ...await files.ids(".solobase/archive", ".json")]);
  for (const id of keys) await resultOf(files, id);
}

export type Notice = (message: string) => void;

export async function readableItems<T>(ids: string[], read: (id: string) => Promise<T>, report?: Notice) {
  const items: T[] = [];
  for (const id of ids) {
    try {
      items.push(await read(id));
    } catch (error) {
      if (!report || !isAppError(error)) throw error;
      report(error.message);
    }
  }
  return items;
}

function privateParent(bytes: Buffer, type: ResourceType) {
  if (type === "article") return isTrue(parseFrontMatterInner(splitFile(bytes.toString("utf8")).inner ?? "").fields.draft);
  try {
    return z.object({ private: z.boolean() }).parse(JSON.parse(bytes.toString("utf8"))).private;
  } catch {
    return conflict("分类可见性无法读取，请核对");
  }
}

/** 目标目录的身份用逐层文件内容核对，不能把本机路径、inode 或时间戳带到另一台电脑。 */
export async function destination(files: WorkspaceFiles, input: { type: ResourceType; folder: string }) {
  const snapshots = [];
  let inherited = false;
  let parent = "";
  if (input.folder) {
    for (const name of relativeName(input.folder).split("/")) {
      parent = parent ? parent + "/" + name : name;
      const key = input.type === "article" ? `docs/${parent}/_index.md` : `.solobase/categories/${input.type}s/${parent}/_index.json`;
      const bytes = await files.bytes(key);
      snapshots.push(bytes ? sha256Hex(bytes) : "");
      if (bytes && privateParent(bytes, input.type)) inherited = true;
    }
  }
  return { hash: sha256Hex(JSON.stringify(snapshots)), inherited };
}

async function skillFiles(files: WorkspaceFiles, id: string, names: z.infer<typeof skillMeta>["files"]) {
  const output: SkillFile[] = [];
  const paths = new Set(await files.packageFiles(`skills/${id}`));
  paths.delete("SKILL.md");
  for (const item of names) {
    if (!paths.delete(item.path)) conflict(`缺少 Skill 文件：${item.path}`);
    output.push(await files.describe(packageKey(id, item.path), item.path, item.purpose));
  }
  if (paths.size) conflict("Skill 文件清单有变化，请核对未登记的文件");
  return output;
}

export async function readSkill(files: WorkspaceFiles, id: string): Promise<SkillDetail> {
  const receipt = await resultOf(files, id);
  if (receipt?.type !== "skill") conflict("缺少 Skill 归档凭证，请核对");
  const meta = await files.json(metaKey(id), skillMeta);
  if (!meta) conflict("没有找到 Skill 元数据");
  const entry = await files.bytes(packageKey(id, "SKILL.md"));
  if (!entry) conflict("缺少 SKILL.md");
  const paths = meta.files.map(item => item.path);
  const definition = meta.original
    ? projectSkill(entry.toString("utf8"),paths,meta.original)
    : parseSkill(entry.toString("utf8"),paths);
  const items = [fileInfo("SKILL.md", "技能入口", entry), ...await skillFiles(files, id, meta.files)];
  const { inherited, hash } = await destination(files, { type: "skill", folder: meta.folder });
  const source = await resolveSource(files, meta.source);
  const version = sha256Hex(JSON.stringify([meta, items, hash]));
  return { id, ...definition, title:meta.original ?? definition.title, abilityInfo:meta.abilityInfo, directories:meta.directories, folder: meta.folder, private: meta.private, source, inherited, files: items, version };
}
