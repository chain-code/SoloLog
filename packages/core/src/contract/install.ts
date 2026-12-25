import { z } from "zod";
import { AI_TOOLS, type AiTool } from "./ai.ts";
import { resourceRef, type ResourceRef } from "./resources.ts";

export type InstallProbe = (client: AiTool) => Promise<{ version: string; skill: boolean; readOnlyAgent: boolean }>;

interface Installation {
  projectId: string;
  ref: ResourceRef;
  title: string;
  version: string;
  client: AiTool;
  mode: "files" | "local" | "blocked";
  paths: string[];
  dependencies: string[];
  usage: string;
}

export interface InstallPlan extends Installation {
  ticket: string;
  project: string;
  clientVersion: string;
  retained?: string[];
  root?: string;
  impact: string;
  blocked: string[];
  already: boolean;
}

export interface Installed extends Installation {
  source: "current" | "changed" | "removed";
  files: "installed" | "modified" | "missing" | "local" | "unknown";
  clients?: {name:string;entry:string;files:Installed["files"]}[];
  recognized: "verified" | "unknown";
  ready: "missing" | "unknown" | "ready";
}

const scope = z.object({ binding: z.uuid(), projectId: z.uuid() }).strict();
const approval = z.object({ ticket: z.uuid() }).strict();
export const installable = resourceRef.extend({ id: z.uuid(), type: z.enum(["skill", "agent", "workflow"]) });
export const installInputs = {
  "install.plan": scope.extend({ client: z.enum(AI_TOOLS), ref: installable }),
  "install.confirm": approval.extend({ confirmed: z.literal(true) }),
  "install.cancel": approval,
  "install.list": scope,
  "install.unbind": z.object({ projectId: z.uuid(), confirmed: z.literal(true) }).strict(),
};
