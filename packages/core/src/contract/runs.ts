import { z } from "zod";
import { resourceRef, type ResourceRef } from "./resources.ts";
import type { SkillFile } from "./workspace.ts";

export interface RunSource extends ResourceRef { title: string; version: string }
export interface RunStep {
  action: string;
  executor: RunSource | null;
  expected: string;
  input?: string;
  output?: string;
  url?: string;
  permissions: string[];
}
export interface RunFile extends SkillFile {
  platform: string; version: string; kind: string; interpreter: string;
  parameters: string; target: string; conflict: string;
}
export interface RunView {
  token: string;
  source: RunSource;
  input: string;
  references: RunSource[];
  dependencies: RunSource[];
  effects: string[];
  blocked: string[];
  steps: RunStep[];
  files: RunFile[];
  /** 下一步，从 0 开始。完成时等于步骤数。 */
  index: number;
  state: "ready" | "failed" | "unknown" | "done";
  error?: string;
  result?: string;
  saved?: string;
  appended?: boolean;
  unknown?: "step" | "save" | "append";
  unknownTarget?: RunSource;
}
export interface RunAppend { ticket: string; target: RunSource; text: string }
export interface RunEvent { token: string; index: number; message: string }

const item = z.strictObject({ binding: z.uuid(), ref: resourceRef });
const event = z.strictObject({ token: z.uuid() });
const task = event.extend({ binding: z.uuid() });
const approval = task.extend({ confirmed: z.literal(true) });
const step = approval.extend({ step: z.int().nonnegative() });
export const runInputs = {
  "runs.pending": item,
  "runs.prepare": item.extend({
    version: z.string().min(1).max(64), input: z.string(), references: z.array(resourceRef),
  }),
  "runs.step": step.extend({ input: z.string() }),
  "runs.resolve": step.extend({ applied: z.boolean(), output: z.string() }),
  "runs.cancel": task,
  "runs.reveal": task.extend({ path: z.string().min(1).max(2048) }),
  "runs.save": task,
  "runs.review": task.extend({ ref: resourceRef }),
  "runs.append": approval.extend({ ticket: z.uuid() }),
  "runs.onEvent": event,
};
export type RunArgs<K extends keyof typeof runInputs> = z.infer<typeof runInputs[K]>;
