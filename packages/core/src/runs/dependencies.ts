import type { ProjectModel } from "../model.ts";
import type { ResourceDetail } from "../contract/library.ts";
import type { ResourceRef } from "../contract/resources.ts";
import type { RunArgs, RunEvent, RunView } from "../contract/runs.ts";
import type { Settings } from "../contract/settings.ts";
import type { createStepJobs } from "../jobs/steps.ts";

export type RecordState = { digest: string; view: RunView; draftId?: string };

export interface Receipts {
  location(sourceId:string, ref:ResourceRef):string;
  checkpoint(key:string, record:RecordState):Promise<void>;
  recover(key:string):Promise<RecordState|undefined>;
  clear(key:string):Promise<void>;
}

export interface RunDependencies {
  binding(): string;
  source(binding: string): Promise<string>;
  settings(): Pick<Settings,"ai">;
  jobs: ReturnType<typeof createStepJobs>;
  model?: ProjectModel;
  detail(input: RunArgs<"runs.pending">, client:Settings["ai"]["tool"]): Promise<ResourceDetail>;
  article(binding: string, ref: ResourceRef): Promise<{ title: string; version: string; body: string }>;
  save(binding: string, id: string, title: string, body: string): Promise<void>;
  append(binding: string, ref: ResourceRef, version: string, text: string): Promise<void>;
  open(url: string): Promise<void>;
  reveal(binding: string, ref: ResourceRef, version: string, path: string): Promise<void>;
  emit(event: RunEvent): void;
}
