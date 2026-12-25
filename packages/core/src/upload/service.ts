import type { UploadApproval, ChangeEntry } from "../contract/jobs.ts";
import type { Settings } from "../contract/settings.ts";
import { changeDiff } from "./changes.ts";
import { inspectRepo } from "../git/git.ts";
import { uploadChecked } from "./managed.ts";
import { blockedReview, reviewUpload, type Inventory } from "./review.ts";
import { type JobSpec, repoResource } from "../jobs/runner.ts";
import { checkConnections } from "../settings/vaultCheck.ts";
import type { VaultSession } from "../vault/session.ts";

export function sourceCommands(session:VaultSession, requireVaultPath:()=>string,
  settings:()=>Settings, verifyInventory:Inventory) {
  return {
    async changes() {
      const root = requireVaultPath();
      const current = settings();
      return session.managed(root, async files =>
        (await reviewUpload(files, current, verifyInventory, session.current())).view)
        .catch(error => blockedReview(root, error));
    },
    diff: async (filePath:string, scope?:ChangeEntry["scope"]) => changeDiff(requireVaultPath(), filePath, scope ?? "worktree"),
  };
}

export function uploadJob(current:Settings, session:VaultSession, verifyInventory:Inventory, review?:UploadApproval):JobSpec {
  return {
    kind:"upload",
    resources: current.vaultPath ? [repoResource(current.vaultPath)] : [],
    paths: [{ label: "内容仓库", path: current.vaultPath }],
    run: async (job) => {
      job.log("info", "正在复核资料清单、暂存区与待推历史");
      if (current.deployRepoPath || current.hugoProjectPath) await checkConnections(current, current, inspectRepo);
      return session.managed(current.vaultPath, files =>
        uploadChecked(job, files, current, verifyInventory, review, session.current()));
    },
  };
}
