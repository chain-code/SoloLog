import { z } from "zod";
import { agentSchema, packageType, toolSchema, workflowSchema, type ResourceSummary } from "./resources.ts";

export const skillSchema = z.object({
  scenario: z.string(), inputs: z.string(), result: z.string(), steps: z.array(z.string()), example: z.string(),
}).strict();

export const sourceSchema = z.object({
  id: z.uuid().optional(), path: z.string().max(2048), version: z.string().min(1).max(64),
}).strict();

export const draftSchema = z.object({
  id: z.uuid(), type: z.enum(["article", ...packageType.options]), title: z.string().max(200),
  body: z.string(), skill: skillSchema, folder: z.string().max(2048), private: z.boolean(),
  source: sourceSchema.optional(),
  answer: z.literal(true).optional(),
  kind: z.enum(["project", "mcp", "run"]).optional(),
  tool: toolSchema.optional(), agent: agentSchema.optional(), workflow: workflowSchema.optional(),
}).strict();

export type SkillFields = z.infer<typeof skillSchema>;
export function emptySkill(): SkillFields {
  return { scenario: "", inputs: "", result: "", steps: [], example: "" };
}

export type DraftInput = z.infer<typeof draftSchema>;
export type DraftSummary = Pick<DraftInput, "id" | "type" | "title" | "source" | "answer" | "kind" | "body"> & { version: string; updated: number };
export interface SkillFile { path: string; purpose: string; size: number; digest: string }
export interface Draft extends DraftInput { version: string; updated: number; files: SkillFile[]; inherited?: boolean }
export interface SkillSummary {
  id: string; title: string; folder: string; private: boolean; inherited: boolean; version: string;
}
export interface SkillDetail extends SkillSummary {
  abilityInfo?:ResourceSummary["abilityInfo"];
  directories?: string[];
  body?: string;
  skill: SkillFields; files: SkillFile[]; source?: DraftInput["source"];
}
export interface WorkspaceList {
  binding: string;
  sourceId?: string;
  problem?: string;
  drafts: DraftSummary[];
}

const scope = z.object({ binding: z.uuid() }).strict();
const target = scope.extend({ id: z.uuid() });
const current = target.extend({ version: z.string().min(1).max(64) });
export const attachmentSchema = z.object({ path: z.string().min(1).max(2048), base64: z.base64(), purpose: z.string() }).strict();

export const workspaceInputs = {
  "workspace.enable": scope.extend({ confirmed: z.literal(true) }),
  "workspace.draft": target,
  "workspace.save": scope.extend({ draft: draftSchema, version: current.shape.version.optional(), attachment: attachmentSchema.optional(), removeFile: z.string().optional() }),
  "workspace.discard": current,
  "workspace.archive": current,
  "workspace.extract": scope.extend({ path: z.string().max(2048), version: current.shape.version }),
};

export const nativeFiles: Record<DraftInput["type"], string[]> = {
  article: [], skill:["SKILL.md"], tool:["tool.yaml"], agent:["agent.yaml","instructions.md"], workflow:["workflow.yaml"],
};

function hasToolContent(tool: DraftInput["tool"]): boolean {
  if (!tool) return false;
  const { purpose, url, platform, version, usage, output } = tool;
  return [purpose, url, platform, version, usage, output].some(text => text.trim());
}

function hasAgentContent(agent: DraftInput["agent"]): boolean {
  if (!agent) return false;
  const { role, instructions, example, permissions, dependencies } = agent;
  return [role.trim(), instructions.trim(), example.trim(), permissions.length, dependencies.length].some(Boolean);
}

function hasWorkflowContent(workflow: DraftInput["workflow"]): boolean {
  if (!workflow) return false;
  const { input, goal, steps } = workflow;
  return [input.trim(), goal.trim(), ...steps.flatMap(step => [step.executor, step.action.trim(), step.output.trim()])].some(Boolean);
}

/** IN-01 仅检查当前类型可编辑的内容。首存附件和清空已有待办由保存流程处理。 */
export function hasDraftContent(item: DraftInput): boolean {
  if (item.title.trim()) return true;
  switch (item.type) {
    case "article": return Boolean(item.body.trim());
    case "skill": {
      const { scenario, inputs, result, steps, example } = item.skill;
      return [scenario, inputs, result, ...steps, example].some(text => text.trim());
    }
    case "tool": return hasToolContent(item.tool);
    case "agent": return hasAgentContent(item.agent);
    case "workflow": return hasWorkflowContent(item.workflow);
  }
}
