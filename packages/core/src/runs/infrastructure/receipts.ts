import type { Receipts, RecordState } from "../dependencies.ts";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError } from "../../contract/errors.ts";
import { reference, resourceRef, type ResourceRef } from "../../contract/resources.ts";
import type { RunView } from "../../contract/runs.ts";
import { isErrno, writeFileAtomic } from "../../util/fsx.ts";
import { sha256Hex } from "../../util/hash.ts";
import { uncertain } from "../domain/progress.ts";

const source = resourceRef.extend({ title: z.string(), version: z.string() });
const step = z.object({
  action: z.string(), executor: source.nullable(), expected: z.string(),
  input: z.string().optional(), output: z.string().optional(), url: z.string().optional(),
  permissions: z.array(z.string()),
});
const receipt = z.object({
  digest: z.string(), draftId: z.uuid().optional(),
  view: z.object({
    source, input: z.string(), references: z.array(source), dependencies: z.array(source),
    steps: z.array(step), index: z.int().nonnegative(), effects: z.array(z.string()),
    unknown: z.enum(["step", "save", "append"]).optional(),
    saved: z.uuid().optional(), appended: z.boolean().optional(), unknownTarget: source.optional(),
  }),
});

export function location(dataDir: string, sourceId: string, ref: ResourceRef) {
  return path.join(dataDir, "runs", sha256Hex(JSON.stringify([sourceId, reference(ref)])) + ".json");
}

/** 本机只存交接与核实所需的版本、步骤、目标和输入输出，不存引用正文、角色指令、凭据配置或审批票据。 */
export async function checkpoint(file: string, record: RecordState) {
  const { view } = record;
  if (!view.unknown && (view.state === "done" || !view.index)) return rm(file, { force: true });
  await writeFileAtomic(file, JSON.stringify(receipt.parse(record)));
}

export async function recover(file: string): Promise<RecordState | undefined> {
  try {
    const raw = await readFile(file, "utf8");
    const record = receipt.parse(JSON.parse(raw));
    const view: RunView = { ...record.view, token: randomUUID(), state: "ready", blocked: [], files: [] };
    if (view.index === view.steps.length) view.result = view.steps[view.index - 1].output;
    if (view.unknown) uncertain(view);
    return { ...record, view };
  } catch (error) {
    if (isErrno(error, "ENOENT")) return;
    throw new AppError("conflict", "本机回执无法读取，请先核对上次操作");
  }
}

export function receipts(dataDir:string): Receipts {
  return {
    location:(sourceId,ref)=>location(dataDir,sourceId,ref),
    checkpoint,
    recover,
    clear:file=>rm(file,{force:true}),
  };
}
