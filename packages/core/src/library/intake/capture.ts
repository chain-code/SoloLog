import type { AssetCapture, CaptureResult } from "../../contract/capture.ts";
import { AppError } from "../../contract/errors.ts";
import { emptySkill, draftSchema, type DraftInput, type SkillFile } from "../../contract/workspace.ts";
import { credential } from "../../util/credential.ts";
import { sha256Hex } from "../../util/hash.ts";
import { captureId, originKey, origins, receiptKey } from "../../vault/captureRecords.ts";
import { inspectFormat } from "../../vault/format.ts";
import { revise } from "../../vault/revision.ts";
import type { VaultSession } from "../../vault/session.ts";
import { conflict, fileInfo, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { nativeFile } from "../catalog/packages.ts";
import { receiptStatus, requestKey } from "./receipts.ts";
import { destination, draftKey, resultOf } from "../catalog/records.ts";
import { attachmentKey, type DraftRecord } from "./records.ts";

interface Material {
  draft: DraftInput;
  origin?: { path: string; version: string }[];
  attachment?: { path: string; purpose: string; bytes: Buffer };
}

export interface ProjectCaptures {
  store(binding: string, input: Material & { projectId: string; requestId: string }): Promise<CaptureResult>;
  status(binding: string, projectId: string, requestId: string): Promise<CaptureResult>;
}

export function fromClient(input: AssetCapture, key: string): Material {
  const { type, title, content, source } = input;
  const draft: DraftInput = {
    id:captureId(key), type, title, folder:"", private:true, body:"", kind:"mcp",
    skill:emptySkill(),
  };
  switch (type) {
    case "article": draft.body = content; break;
    case "skill": draft.skill.scenario = content; break;
    case "agent":
      draft.agent = { role:title, instructions:content, permissions:[], dependencies:[], example:"" };
      break;
    case "workflow": draft.workflow = { goal:content, input:"", steps:[] }; break;
    case "tool":
      draft.tool = { kind:"file", purpose:content, url:"", platform:"", version:"", usage:"", output:"" };
      break;
  }
  return { draft, origin:source ? [{ path:source,version:"" }] : [] };
}

function collectInput(material: Material, id: string) {
  const input = draftSchema.parse({ ...material.draft, id, private:true, source:undefined, kind:material.draft.kind ?? "project" });
  const origin = origins.parse(material.origin ?? []);
  if (credential(JSON.stringify([input,origin]))) invalid("内容或出处疑似含凭据，请移除后再投递");
  return { input,origin };
}

function original(input: DraftInput, attachment: Material["attachment"]) {
  if (!attachment) return;
  const name = relativeName(attachment.path);
  if (input.type !== "tool" || input.tool?.kind !== "file" || nativeFile("tool",name)) {
    invalid("只有本机已核对的工具原件可以随预览存入");
  }
  return fileInfo(name,attachment.purpose,attachment.bytes);
}

async function additions(files: WorkspaceFiles, input: DraftInput, items: SkillFile[], key: string, digest: string) {
  if (await resultOf(files,input.id) || (await files.names("inbox/" + input.id)).length || await files.bytes(originKey(input.id))) {
    conflict("收集目标已存在，请核对回执");
  }
  const record: DraftRecord = { input, files:items, updated:Date.now(), destination:(await destination(files,input)).hash };
  const receipt = { status:"pending", digest, id:input.id, type:input.type };
  return new Map<string, Buffer>([
    [draftKey(input.id),Buffer.from(JSON.stringify(record))],
    [receiptKey(key),Buffer.from(JSON.stringify(receipt))],
  ]);
}

export async function receive(
  files: WorkspaceFiles, journal: string, sourceId: string, key: string, material: Material, verify?: () => Promise<void>,
): Promise<CaptureResult> {
  const previous = await receiptStatus(files,key);
  if (previous.status === "expired") return previous;
  const id = captureId(key);
  const { input,origin } = collectInput(material,id);
  const info = original(input,material.attachment);
  // 老回执由请求内容计算。来源类型属于本机分流信息，不改变去重结果。
  const {kind:_kind,...content} = input;
  const digest = sha256Hex(JSON.stringify([content,origin,info]));
  if (previous.status !== "unknown") return receiptStatus(files,key,digest);
  const after = await additions(files,input,info ? [info] : [],key,digest);
  if (origin.length) after.set(originKey(id),Buffer.from(JSON.stringify(origin)));
  if (info && material.attachment) after.set(attachmentKey(id,info.path),material.attachment.bytes);
  await verify?.();
  if ((await inspectFormat(files.root)).sourceId !== sourceId) conflict("资料源已切换");
  await revise(files,journal,sourceId,new Map(),after);
  return { status:"pending",draftId:id };
}

export function createCaptures(session: VaultSession, root: () => Promise<string>): ProjectCaptures {
  async function access(binding: string, project: string, request: string, input?: Material) {
    return session.access(await root(),binding,async (files,journal) => {
      const { sourceId } = await inspectFormat(files.root);
      if (!sourceId) throw new AppError("not_configured","请先启用资料仓库");
      const key = requestKey(sourceId,"project",project,request);
      return input ? receive(files,journal,sourceId,key,input) : receiptStatus(files,key);
    });
  }
  return {
    store: (binding,input) => access(binding,input.projectId,input.requestId,input),
    status: (binding,project,request) => access(binding,project,request),
  };
}
