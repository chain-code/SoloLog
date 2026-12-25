import { AppError } from "../contract/errors.ts";
import type { Settings } from "../contract/settings.ts";
import { inspectRepo } from "../git/git.ts";
import { JobRunner, type JobSpec, repoResource } from "../jobs/runner.ts";
import { type Logger } from "../logger.ts";
import { runPublish } from "./deploy.ts";
import { deleteStaleFiles } from "./privateCheck.ts";
import type { PublishApproval } from "../contract/publication.ts";
import { checkConnections } from "../settings/vaultCheck.ts";
import type { VaultSession } from "../vault/session.ts";
import type { createPublication } from "./service.ts";

export function publicationJob(current: Settings, session:VaultSession,
  publish:ReturnType<typeof createPublication>,approval?:PublishApproval):JobSpec {
  if (approval) {
    const spec = publish.spec(approval);
    return {...spec,run:job=>session.deliver(current.vaultPath,"publish",()=>spec.run(job))};
  }
  const holds = (...dirs: string[]) => dirs.filter(Boolean).map(repoResource);
  const kind = "publish";
  return {
    kind,
    resources: holds(current.hugoProjectPath, current.deployRepoPath),
    paths: [
      { label: "Hugo 工程", path: current.hugoProjectPath },
      { label: "部署仓库", path: current.deployRepoPath },
    ],
    run: async (job) => {
      if (current.vaultPath && current.deployRepoPath) await checkConnections(current, current, inspectRepo);
      return session.deliver(current.vaultPath, kind, () => runPublish(job, {
        vaultRoot: current.vaultPath,
        hugoRoot: current.hugoProjectPath,
        deployRoot: current.deployRepoPath,
        buildCommand: current.buildCommand,
      }));
    },
  };
}

function removable(runner:JobRunner, jobId:string) {
  const job = runner.get(jobId);
  const check = job.kind === "publish" ? job.result.privateCheck : undefined;
  if (!check || job.status === "running") {
    throw new AppError("bad_request", "这个任务没有可以删的旧文件");
  }
  const busy = runner.last().find((item) => item.kind === "publish" && item.status === "running");
  if (busy) {
    throw new AppError("busy", "发布任务正在执行", { jobId: busy.id, kind: busy.kind });
  }
  return check;
}

export function staleFiles(runner: JobRunner,logger:Logger) {
  return async function deleteStale(jobId:string,files:string[]) {
    const check = removable(runner,jobId);
    const deleted = await deleteStaleFiles(check, files);
    runner.appendLog(jobId, "info", `已删除 ${deleted.length} 个以前留下的文件`);
    logger.info(`已删除部署仓库里私有文章的旧文件：${deleted.join("、")}`);
    return { deleted };
  };
}
