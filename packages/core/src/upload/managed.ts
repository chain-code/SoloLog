import type { UploadApproval } from "../contract/jobs.ts";
import type { Settings } from "../contract/settings.ts";
import { commandFailed, credential, type JobContext, type JobOutcome } from "../jobs/runner.ts";
import dayjs from "dayjs";
import type { WorkspaceFiles } from "../vault/workspace.ts";
import { conflictFiles, gitQuery, hasStagedChanges, mergeInProgress, runGit, unpushedCommits } from "../git/git.ts";
import { assertTree, uploadTree, stop } from "../git/objects.ts";
import { approve, reviewUpload, targetOf, uploadRange, type UploadPlan } from "./review.ts";
import { normalizedLineEndings } from "./scope.ts";
import { conflictNotes, unresolvedConflicts } from "./conflicts.ts";

type Target = UploadPlan["target"];

function sameTarget(before: Target, after: Target) {
  if (before.branch !== after.branch || before.remote !== after.remote || before.name !== after.name || before.ref !== after.ref) {
    stop("远端地址或分支已变化，请重新核对");
  }
}

/** 已暂存的变更保留原样。只向 Git 传入审阅过的工作区路径。 */
function toStage(plan: UploadPlan) {
  return plan.view.entries.filter(item => item.scope === "worktree").map(item => ":(literal)" + item.path);
}

async function verifyStage(repo: string, plan: UploadPlan) {
  const staged = await uploadTree(repo);
  for (const entry of plan.view.entries) {
    if (entry.scope !== "worktree") continue;
    const key = entry.path;
    const before = plan.approved.get(key);
    const after = staged.get(key);
    if (before && after && before !== after && await normalizedLineEndings(repo, key, before, after)) {
      plan.approved.set(key, after);
    }
  }
  assertTree(plan.approved, staged, "暂存区");
}

async function stage(job: JobContext, files: WorkspaceFiles, plan: UploadPlan) {
  const paths = toStage(plan);
  if (!paths.length) job.skip("add");
  else job.stage("add");
  let batch: string[] = [];
  for (const key of paths) {
    if (batch.join(" ").length + key.length > 12000 && batch.length) {
      files.check();
      await runGit(job, files.root, ["add", "--", ...batch], { killable: false });
      batch = [];
    }
    batch.push(key);
  }
  files.check();
  if (batch.length) await runGit(job, files.root, ["add", "--", ...batch], { killable: false });
  await verifyStage(files.root, plan);
}

async function commit(job: JobContext, files: WorkspaceFiles, plan: UploadPlan) {
  const repo = files.root;
  const [merging, staged] = await Promise.all([mergeInProgress(repo), hasStagedChanges(repo)]);
  if (!staged && !merging) {
    job.skip("commit");
    job.log("info", "暂存区没有改动，跳过 git commit");
    return "";
  }
  files.check();
  job.stage("commit");
  const message = "docs: update " + dayjs().format("YYYY-MM-DD HH:mm:ss");
  job.result({ commitMessage: message });
  await runGit(job, repo, ["commit", "-m", message], { killable: false });
  assertTree(plan.approved, await uploadTree(repo, "HEAD"), "提交树");
  return message;
}

async function pull(job: JobContext, files: WorkspaceFiles, target: Target): Promise<JobOutcome | undefined> {
  job.stage("pull");
  files.check();
  const repo = files.root;
  await runGit(job, repo, ["fetch", "--no-tags", "--", target.name]);
  files.check();
  const result = await runGit(job, repo, ["merge", "--no-edit", "@{upstream}"], { allowFailure: true, killable: false });
  if (!result.exitCode) return;
  const conflicts = await conflictFiles(repo);
  if (!conflicts.length) throw commandFailed("git merge", result);
  const notes = await conflictNotes(repo, conflicts);
  job.result({ conflictFiles: conflicts, conflictNotes: notes });
  return { status: "conflict", message: "git pull 出现冲突，请先解决冲突后再上传" };
}

async function confirmRemote(job: JobContext, repo: string, target: Target, expected: string) {
  const result = await runGit(job, repo, ["ls-remote", "--refs", "--", target.name, target.ref], { allowFailure: true });
  if (result.exitCode || result.stdout.trim() !== expected + "\t" + target.ref) {
    stop("远端已变化或推送结果待核实，请重新核对分支与提交");
  }
}

async function verifyPush(repo: string, before: UploadPlan, after: Awaited<ReturnType<typeof uploadRange>>, message: string) {
  const { target, commits } = after;
  if (before.sourceId !== after.sourceId) stop("资料来源已改变，请重新核对");
  const expected = before.view.pending.map(item => item.commit);
  if (message) expected.push(target.head);
  if (before.target.base !== target.base || expected.join() !== commits.join()) stop("待推历史已变化，请重新核实合并结果");
  assertTree(before.approved, await uploadTree(repo, target.head), "待推提交");
  assertTree(before.approved, await uploadTree(repo), "合并后的暂存区");
  // 提交钩子可能改写本次新建的提交说明。之前的提交说明已按提交 ID 核对过。
  if (message && credential(await gitQuery(repo).raw(["show", "-s", "--format=%B", target.head]))) {
    stop("提交说明含疑似凭据，请重新核对");
  }
}

/** UP-01 没有远端回执时，重试按 fetch 后的真实提交对账。只推一个核准的对象到一个分支。 */
async function push(job: JobContext, files: WorkspaceFiles, settings: Settings, target: Target, message: string): Promise<JobOutcome> {
  const repo = files.root;
  const previous = message ? 0 : await unpushedCommits(repo);
  await confirmRemote(job, repo, target, target.base);
  const current = await targetOf(settings);
  sameTarget(target, current);
  if (current.head !== target.head || current.base !== target.base) stop("待推范围已变化，请重新核实");
  files.check();
  job.stage("push");
  const result = await runGit(job, repo, ["push", "--progress", "--no-follow-tags", "--recurse-submodules=no", "--", target.name, target.head + ":" + target.ref], { allowFailure: true });
  if (result.exitCode) stop("git push 未确认成功，请核对日志和远端，重试将先拉取对账");
  await confirmRemote(job, repo, target, target.head);
  if (message) return { status: "success", message: `上传完成：${message}` };
  return { status: "success", message: previous ? `上传完成：推送了之前的 ${previous} 个提交` : "上传完成：推送了合并的结果" };
}

export async function uploadChecked(
  job: JobContext, files: WorkspaceFiles, settings: Settings, approval?: UploadApproval, binding = "",
): Promise<JobOutcome> {
  const repo = files.root;
  const plan = await reviewUpload(files, settings, binding);
  const { remote, destination } = plan.target;
  job.log("info", `资料仓库 ${repo} → ${remote} · ${destination}`);
  const conflicts = await unresolvedConflicts(repo);
  if (conflicts.length) {
    job.result({ conflictFiles: conflicts });
    return { status: "conflict", message: "冲突文件仍有标记，请处理后再上传" };
  }
  approve(plan.view, approval);
  await stage(job, files, plan);
  const message = await commit(job, files, plan);
  sameTarget(plan.target, await targetOf(settings));
  const conflict = await pull(job, files, plan.target);
  if (conflict) return conflict;
  const merged = await uploadRange(settings);
  sameTarget(plan.target, merged.target);
  if (!merged.commits.length) {
    job.skip("push");
    return { status: "success", message: "git pull 完成后未检测到仓库变更，任务已结束" };
  }
  await verifyPush(repo, plan, merged, message);
  return push(job, files, settings, merged.target, message);
}
