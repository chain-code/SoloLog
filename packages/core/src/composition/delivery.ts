import type { MemoryBackupInfo } from "../contract/memory.ts";
import type { BackupWrite } from "../memory/index.ts";
import { gitQuery, requireBranch, requireGitRepo } from "../git/git.ts";
import type { WorkspaceAccess } from "../vault/access.ts";
import { backupName, vaultBackup } from "../vault/backup.ts";
import { JobRunner } from "../jobs/runner.ts";
import { type Logger } from "../logger.ts";
import { SettingsStore } from "../settings/store.ts";
import { VaultSession } from "../vault/session.ts";
import type { Core } from "./api.ts";
import { sourceCommands, uploadJob } from "../upload/service.ts";
import { publicationJob, staleFiles } from "../publish/jobs.ts";

/** 仅查询本地 Git。只有进入资料上传面板后才审阅整仓变更。 */
async function backupState(root: string): Promise<MemoryBackupInfo["state"]> {
  const git = gitQuery(root);
  const status = await git.status(["--ignored", "--untracked-files=all", "--", backupName]);
  if (status.ignored?.includes(backupName)) return "ignored";
  if (status.files.length) return "changed";
  if (!status.tracking) return "local";
  if (status.ahead && await git.raw(["rev-list", "--max-count=1", "@{upstream}..HEAD", "--", backupName])) return "pending";
  return "synced";
}

export function backupStorage(access: WorkspaceAccess, current: () => string) {
  return (request?: BackupWrite): Promise<MemoryBackupInfo> => {
    const binding = request ? request.binding : current();
    return access(binding, async files => {
      const { root } = files;
      await requireGitRepo(root, "资料仓库", "vaultPath");
      const branch = await requireBranch(root, "资料仓库");
      const backup = await vaultBackup(files, request);
      const state = backup ? await backupState(root).catch(() => "local" as const) : "missing";
      return { root, binding, branch, backup, state };
    }, request !== undefined);
  };
}

export function delivery(runner: JobRunner, settings: SettingsStore, session:VaultSession,
  publish:Core["publish"], requireVaultPath:()=>string, logger:Logger): Pick<Core,"jobs"|"git"> {
  return {
    jobs: {
      start: (kind,review,approval) => runner.start(kind==="upload" && !approval
        ? uploadJob(settings.value,session,review)
        : publicationJob(settings.value,session,publish,approval)),
      get: (id) => runner.get(id),
      last: () => runner.last(),
      cancel: (id) => runner.cancel(id),
      deleteStale: staleFiles(runner,logger),
    },
    git: sourceCommands(session,requireVaultPath,()=>settings.value),
  };
}
