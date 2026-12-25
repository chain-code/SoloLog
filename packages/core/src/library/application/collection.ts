import type { WorkspaceAccess } from "../../vault/access.ts";
import { randomUUID } from "node:crypto";
import { MAX_IMAGE_BYTES, type CommandArgs } from "../../contract/commands.ts";
import { AppError } from "../../contract/errors.ts";
import { draftSchema, hasDraftContent, type DraftInput, type SkillFile, type WorkspaceList } from "../../contract/workspace.ts";
import { importLegacyLinks } from "../bookmarks/legacy.ts";
import { enableFormat } from "../../git/isolation.ts";
import { extractSkill } from "../catalog/skill.ts";
import { readDoc } from "../../vault/docs.ts";
import { inspectFormat } from "../../vault/format.ts";
import { registerSource } from "../../vault/identities.ts";
import { sha256Hex } from "../../util/hash.ts";
import { imageContentType } from "../../vault/paths.ts";
import { conflict, fileInfo, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { archive, discard } from "./archive.ts";
import { nativeFile } from "../catalog/packages.ts";
import { revise } from "../../vault/revision.ts";
import { destination, draftKey, resultOf, verifyResults } from "../catalog/records.ts";
import { attachmentKey, draftRecord, draftsOf, readDraft, type DraftRecord } from "../intake/records.ts";

type Save = CommandArgs<"workspace.save">;
type Attachment = NonNullable<Save["attachment"]>;

function acceptFile(draft: DraftInput, names: SkillFile[], attachment: Attachment) {
  const name = relativeName(attachment.path);
  const bytes = Buffer.from(attachment.base64, "base64");
  if (draft.type === "article" && (!imageContentType(name) || !name.startsWith("assets/") || bytes.length > MAX_IMAGE_BYTES)) {
    invalid("文章待办只能添加 assets 下不超过 20MB 的图片");
  }
  const key = name.normalize("NFC").toLowerCase();
  if ((draft.type !== "article" && nativeFile(draft.type,name)) || names.some(item => item.path.normalize("NFC").toLowerCase() === key)) {
    invalid("附件路径重复或占用了自动生成的入口文件（如 SKILL.md）");
  }
  return { bytes, info: fileInfo(name, attachment.purpose, bytes) };
}

async function previousRecord(files: WorkspaceFiles, input: Save) {
  const { draft, version } = input;
  if (await resultOf(files, draft.id)) conflict("该待办已归档或丢弃");
  if (version === undefined) {
    if (await files.bytes(draftKey(draft.id))) conflict();
    return;
  }
  const previous = await draftRecord(files, draft.id);
  if (version !== previous.version || previous.record.input.type !== draft.type) conflict();
  return previous.record;
}

async function prepareDraft(files: WorkspaceFiles, input: Save) {
  const draft = draftSchema.parse(input.draft);
  const previous = await previousRecord(files, input);
  if (!previous && !input.attachment && !hasDraftContent(draft)) invalid("空白待办无需暂存");
  if (previous) {
    draft.source = previous.input.source;
    draft.kind = previous.input.kind;
  }
  else if (draft.source) draft.source = await registerSource(files, draft.source);
  return { draft, previous, items: previous?.files ?? [] };
}

async function removeAttachment(files: WorkspaceFiles,id: string,items: SkillFile[],remove?: string) {
  const before = new Map<string,Buffer>();
  if (!remove) return before;
  const index = items.findIndex(item => item.path === remove);
  if (index < 0) invalid("待办中没有这个附件");
  const key = attachmentKey(id, remove);
  before.set(key,await files.verified(key,items[index]));
  items.splice(index,1);
  return before;
}

async function fileChange(files: WorkspaceFiles,draft: DraftInput,items: SkillFile[],input: Save) {
  const before = await removeAttachment(files,draft.id,items,input.removeFile);
  const after = new Map<string,Buffer>();
  if (input.attachment) {
    const file = acceptFile(draft, items, input.attachment);
    const key = attachmentKey(draft.id, file.info.path);
    if (!before.has(key) && await files.bytes(key)) await files.verified(key, file.info);
    else after.set(key, file.bytes);
    items.push(file.info);
  }
  return { before, after };
}

async function originalDraft(files:WorkspaceFiles, input:Save) {
  const {id} = input.draft;
  const bytes = await files.bytes(draftKey(id));
  if (!bytes || (await draftRecord(files,id)).version !== input.version) conflict();
  return bytes;
}

async function save(files: WorkspaceFiles, input: Save, journal: string, sourceId: string) {
  const { draft, previous, items } = await prepareDraft(files, input);
  const target = await destination(files, draft);
  // 来源登记会补上 id。按读盘时相同的字段顺序生成版本。
  const record: DraftRecord = { input: draftSchema.parse(draft), files: items, updated: Date.now(), destination: target.hash };
  const attachments = input.attachment || input.removeFile ? await fileChange(files,draft,items,input) : undefined;
  const json = JSON.stringify(record);
  let digest: string | undefined;
  if (attachments) {
    const { before,after } = attachments;
    const key = draftKey(draft.id);
    if (previous) before.set(key,await originalDraft(files,input));
    after.set(key, Buffer.from(json));
    await revise(files,journal,sourceId,before,after);
  } else digest = await writeDraft(files,draft.id,json,!!previous);
  const saved = await readDraft(files,draft.id);
  if (saved.version !== sha256Hex(json)) conflict();
  if (digest) files.onSaved?.({ type:"draft",id:draft.id,version:saved.version },[{key:draftKey(draft.id),after:digest}]);
  return saved;
}

async function writeDraft(files:WorkspaceFiles, id:string, json:string, existing:boolean) {
  const key = draftKey(id);
  const bytes = existing ? json + "\n" : json;
  if (existing) await files.write(key,bytes);
  else await files.create(key,bytes);
  return sha256Hex(bytes);
}

async function image(files: WorkspaceFiles, id: string, name: string) {
  const draft = await readDraft(files, id);
  const contentType = imageContentType(name);
  const item = draft.files.find(file => file.path === name);
  if (draft.type !== "article" || !contentType || !item) invalid("当前待办没有这张图片");
  const key = attachmentKey(id, name);
  await files.verified(key, item);
  return { file: await files.locate(key), contentType };
}

async function preview(files: WorkspaceFiles, input: CommandArgs<"workspace.extract">): Promise<DraftInput> {
  const doc = await readDoc(files.root, input.path);
  if (doc.kind !== "article" || doc.version !== input.version) conflict("请先保存并重新读取来源文章");
  return {
    id: randomUUID(), type: "skill", title: doc.title, body: "", skill: extractSkill(doc.title, doc.body),
    private: true, folder: "", source: { path: doc.path, version: doc.version },
  };
}

async function list(files: WorkspaceFiles, binding: string, journal: string): Promise<WorkspaceList> {
  const format = await inspectFormat(files.root);
  const state: WorkspaceList = { ...format, binding, drafts: [] };
  if (format.sourceId) {
    try {
      const report = (message: string) => { state.problem ??= message; };
      state.drafts = await draftsOf(files, report);
      await verifyResults(files);
      await importLegacyLinks(files, journal, format.sourceId);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      state.problem = error.message;
    }
  }
  return state;
}

/** 桌面传绑定和相对标识；锁、资料根和过渡记录由宿主给出。 */
export function createWorkspace(access: WorkspaceAccess, current: () => string, invalidate: () => void) {
  function active<T>(binding: string, action: (files: WorkspaceFiles, journal: string, sourceId: string) => Promise<T>) {
    return access(binding, async (files, journal) => {
      const { problem, sourceId } = await inspectFormat(files.root);
      if (!sourceId) throw new AppError("not_configured", problem ?? "请先核对旧上传和发布入口");
      return action(files, journal, sourceId);
    });
  }
  return {
    list: () => access(undefined, (files, journal) => list(files, current(), journal)),
    enable: (input: CommandArgs<"workspace.enable">) => access(input.binding, async (files, journal) => {
      if (input.confirmed !== true) invalid("需要确认已停用旧交付入口");
      await enableFormat(files.root, files.check);
      return list(files, current(), journal);
    }, true),
    draft: (input: CommandArgs<"workspace.draft">) => active(input.binding, files => readDraft(files, input.id)),
    save: (input: Save) => active(input.binding, (files,journal,sourceId) => save(files, input,journal,sourceId)),
    archive: (input: CommandArgs<"workspace.archive">) =>
      active(input.binding, async (files, journal, sourceId) => {
        const result = await archive(files, journal, sourceId, input);
        if (result.type === "article") invalidate();
        return result;
      }),
    discard: (input: CommandArgs<"workspace.discard">) =>
      active(input.binding, (files, journal, sourceId) => discard(files, journal, sourceId, input)),
    extract: (input: CommandArgs<"workspace.extract">) => access(input.binding, files => preview(files, input)),
    image: (binding: string, id: string, name: string) => active(binding, files => image(files, id, name)),
  };
}
