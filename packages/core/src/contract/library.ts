import { ABILITY_TYPES } from "./libraries.ts";
import { z } from "zod";
import { abilityInfoSchema, resourceRef, resourceType, type ResourceSummary, type ResourceRef } from "./resources.ts";
import { attachmentSchema, draftSchema, nativeFiles, type DraftInput, type SkillFile } from "./workspace.ts";

export interface ResourceDetail extends ResourceSummary {
  draft?: DraftInput;
  note?: string;
  damaged?: { path:string; actual?:SkillFile }[];
  files: SkillFile[];
  dependencies: ResourceRef[];
}
export function resourceSummary(detail: ResourceDetail): ResourceSummary {
  const { draft: _draft, files: _files, dependencies: _dependencies, damaged:_damaged, note:_note, ...result } = detail;
  return result;
}

/** 同一份入口清单供文件树和正文搜索使用，旧包仍显示原生定义。 */
export function abilityFileNames(item:ResourceSummary){
  if(!item.executionFiles||item.type==="bookmark")return item.fileNames;
  const generated=nativeFiles[item.type];
  return item.fileNames.filter(path=>!generated.includes(path));
}

export interface Relation {
  kind: "source" | "body" | "dependency" | "manual";
  incoming: boolean;
  target: ResourceRef;
  title: string;
  path: string;
  missing: boolean;
  reason?: string;
  id?: string;
}
export interface RemovalImpact {
  token: string;
  links: Relation[];
  blocked: boolean;
  public: boolean | null;
  installations: string[];
}
export interface FolderImpact {
  resources: number;
  folders: number;
  version: string;
  hasContent: boolean;
  keepProblem?: string;
  items: Array<Omit<RemovalImpact, "token"> & { title: string }>;
}
export interface VersionEntry {
  id: string;
  source: "session" | "git";
  label: string;
  time: number;
}
export interface ComparedFile {
  path: string;
  before?: { size: number; digest: string; text?: string };
  after?: { size: number; digest: string; text?: string };
}
export interface Comparison { token: string; files: ComparedFile[] }
export interface BookmarkCandidate { label: string; url: string; folder: string }
export const folderType = resourceType.exclude(["article"]);
export interface ResourceFolder { type: z.infer<typeof folderType>; folder: string; private: boolean }

const scope = z.object({ binding: z.uuid() }).strict();
const item = scope.extend({ ref: resourceRef });
const current = item.extend({ version: z.string().min(1).max(64) });
const confirm = scope.extend({ token: z.uuid(), confirmed: z.literal(true) });
const undoToken = z.uuid().optional();
const folder = z.string().max(2048);
const title = z.string().trim().min(1).max(200).optional();
const url = z.string().trim().min(1).max(2048);
const card = { title, description: z.string().optional(), note: z.string().optional() };
const selectedFolder = scope.extend({ type: folderType, folder: folder.min(1) });
const section = scope.extend({ path: folder.min(1) });
const removal = { action: z.enum(["keep", "delete"]), confirmed: z.literal(true), version: z.string().min(1).max(128) };
const folderName = z.string().trim().min(1).max(255);
const filePath = z.string().min(1).max(2048);
const abilityChange = z.discriminatedUnion("action", [
  z.object({action:z.enum(["create","mkdir","remove"]),path:filePath}).strict(),
  z.object({action:z.literal("move"),path:filePath,to:filePath}).strict(),
  z.object({action:z.literal("write"),path:filePath,text:z.string()}).strict(),
]);
export type AbilityChange = z.infer<typeof abilityChange>;
export const libraryInputs = {
  "library.createAbility": scope.extend({type:z.enum(ABILITY_TYPES),folder,title:title.unwrap(),description:z.string().trim().optional()}),
  "section.impact": section,
  "section.remove": section.extend(removal),
  "library.folderImpact": selectedFolder,
  "library.changeFolder": z.union([
    selectedFolder.extend({ action: z.literal("rename"), name: folderName, undoToken }),
    selectedFolder.extend({ action: z.literal("move"), parent: folder, undoToken }),
    selectedFolder.extend({ ...removal, undoToken }),
  ]),
  "library.list": scope,
  "library.folders": scope,
  "library.createFolder": scope.extend({ type: folderType, parent: folder, name: folderName }),
  "library.detail": item,
  "library.searchAbilityFiles": scope.extend({keyword:z.string().max(2048)}),
  "library.file": current.extend({ path: folder }),
  "library.update": current.extend({
    undoToken,
    abilityInfo: abilityInfoSchema.optional(),
    fileChange: abilityChange.optional(),
    draft: draftSchema.optional(), folder: folder.optional(), private: z.boolean().optional(),
    ...card, url: url.optional(), attachments: z.array(attachmentSchema).optional(), removeFiles: z.array(folder).optional(),
    confirmPublic: z.boolean().optional(),
  }),
  "library.visibility": current.extend({ private: z.boolean() }),
  "library.impact": current,
  "library.remove": confirm.extend({undoToken}),
  "library.undoAbility": scope.extend({token:z.uuid()}),
  "library.bookmark": scope.extend({ url, folder: folder.optional(), ...card, private: z.boolean().optional() }),
  "library.refresh": current,
  "library.imports": scope,
  "library.links": item,
  "library.link": item.extend({ target: resourceRef, reason: z.string().trim().min(1) }),
  "library.unlink": item.extend({ id: z.uuid() }),
  "library.history": item,
  "library.compare": current.extend({ entry: z.string().min(1).max(80) }),
  "library.release": scope.extend({ token:z.uuid() }),
  "library.restore": confirm,
};
