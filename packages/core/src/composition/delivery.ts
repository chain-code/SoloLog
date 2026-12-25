import { verifyInventory } from "../library/application/inventory.ts";
import { JobRunner } from "../jobs/runner.ts";
import { type Logger } from "../logger.ts";
import { SettingsStore } from "../settings/store.ts";
import { VaultSession } from "../vault/session.ts";
import type { Core } from "./api.ts";
import { sourceCommands, uploadJob } from "../upload/service.ts";
import { publicationJob, staleFiles } from "../publish/jobs.ts";

export function delivery(runner: JobRunner, settings: SettingsStore, session:VaultSession,
  publish:Core["publish"], requireVaultPath:()=>string, logger:Logger): Pick<Core,"jobs"|"git"> {
  return {
    jobs: {
      start: (kind,review,approval) => runner.start(kind==="upload" && !approval
        ? uploadJob(settings.value,session,verifyInventory,review)
        : publicationJob(settings.value,session,publish,approval)),
      get: (id) => runner.get(id),
      last: () => runner.last(),
      cancel: (id) => runner.cancel(id),
      deleteStale: staleFiles(runner,logger),
    },
    git: sourceCommands(session,requireVaultPath,()=>settings.value,verifyInventory),
  };
}
