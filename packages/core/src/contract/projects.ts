import { z } from "zod";
import { aiEffort, type AiModelOptions, type AiTool } from "./ai.ts";
import type { CaptureResult } from "./capture.ts";
import type { DraftInput, SkillFile } from "./workspace.ts";
import { abilityInfoSchema, type PackageType } from "./resources.ts";

export const projectName = z.string().trim().min(1).max(80).regex(/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]*$/u, "请用文字、数字或短横线命名项目");
const ticket = z.object({ ticket: z.uuid() }).strict();
const target = z.object({ projectId: z.uuid(), turnId: z.uuid(), requestId: z.uuid().optional() }).strict();

const project = z.object({projectId:z.uuid()}).strict();
const asset = project.extend({id:z.string().min(1).max(2048),version:z.string().min(1).max(128)});

export interface ProjectAsset {
  id:string; type:PackageType; title:string; description:string;
  client:string; subproject:string; version:string;
  library?:{id:string;version:string;state:"in"|"diff"};
}
export interface ProjectOriginal extends ProjectAsset {
  installedCopy?:true;
  draft:DraftInput;
  files:SkillFile[];
  entries:SkillFile[];
  related:(ProjectAsset & {draftId:string})[];
  executors?:string[];
}

export const projectInputs = {
  "projects.scan": project,
  "projects.original": asset,
  "projects.file": asset.extend({path:z.string().min(1).max(2048)}),
  "projects.compare": asset,
  "projects.summarize":asset,
  "projects.store": asset.extend({abilityInfo:abilityInfoSchema.extend({description:z.string().trim().min(1).max(2000)}).optional(),confirmVersion:z.string().min(1).max(64).optional()}),
  "projects.bind": ticket.extend({ name: projectName }),
  "projects.prepare": z.object({
    projectId: z.uuid(), question: z.string().trim().min(1).max(4000), effort: aiEffort.optional(),
  }).strict(),
  "projects.cancel": ticket,
  "projects.send": ticket.extend({ approved: z.boolean() }),
  "projects.status": target,
  "projects.collect": target.extend({ origin: z.boolean() }),
};

export interface LocalProject { id: string; name: string }
export interface ProjectEvidence {
  id: string; project: string; path: string; version: string;
  line: number; end: number; excerpt: string; toolFile: boolean;
}
export interface ProjectPlan extends AiModelOptions {
  ticket: string; projectId: string; question: string; tool: AiTool;
  evidence: ProjectEvidence[]; consent: string[]; clarification?: string; notice?:string;
}
export interface ProjectPreview {
  requestId: string; draft: DraftInput; judgment: string; sources: ProjectEvidence[]; file?: ProjectEvidence;
}
export interface ProjectTurn extends AiModelOptions {
  id: string; question: string; tool: AiTool; message: string; previews: ProjectPreview[];
}
export interface ProjectReceipt { requestId: string; result?: CaptureResult; error?: string; warning?: string }
export interface ProjectEvent { projectId: string; stage: "reading" | "thinking" | "collecting" }
