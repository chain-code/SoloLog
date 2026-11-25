import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import type { JobContext, JobOutcome } from "../jobs/runner.ts";
import { commandFailed } from "../jobs/runner.ts";
import { TEMP_FILE_SUFFIX } from "../util/fsx.ts";
import { formatDate } from "../vault/template.ts";
import {
  conflictFiles,
  conflictStages,
  gitQuery,
  hasStagedChanges,
  mergeInProgress,
  requireGitRepo,
  requireUpstream,
  runGit,
  unpushedCommits,
} from "./git.ts";

/** 冲突标记：<<<<<<< 、>>>>>>> 开头的行 */
const CONFLICT_MARKER = /^(<{7}|>{7})(\s|$)/m;

/**
 * 上次合并留下的冲突（P-2），文件里还留着冲突标记的：这时 git add 会把标记一起提交、推上去，所以先拦下。
 * 已经改好（没有标记了）的照常提交，git add 就算解决了冲突。
 */
async function unresolvedConflicts(repo: string): Promise<string[]> {
  const unresolved: string[] = [];
  for (const file of await conflictFiles(repo)) {
    const text = await readFile(path.join(repo, ...file.split("/")), "utf8").catch(() => "");
    if (CONFLICT_MARKER.test(text)) {
      unresolved.push(file);
    }
  }
  return unresolved;
}

/** 文件开头这么多字节里有 0 就当二进制文件（和 git 的判断一样） */
const BINARY_PROBE_BYTES = 8000;

/**
 * P-2：没法在文件里改的冲突（文件里没有冲突标记）要说清楚现在文件夹里留的是哪一份、重新上传会怎样：
 * 一边改了一边删了的；图片这类二进制文件两边都改了的（文件夹里是这台电脑的版本）。
 */
async function conflictNotes(repo: string, files: readonly string[]): Promise<string[]> {
  const notes: string[] = [];
  for (const file of files) {
    const stages = await conflictStages(repo, file);
    if (!stages.has(2) && stages.has(3)) {
      notes.push(`${file}：这台电脑删了它，另一边改了它。文件夹里现在是另一边改过的版本，重新上传就保留它；要删掉，先删了这个文件再上传`);
      continue;
    }
    if (stages.has(2) && !stages.has(3)) {
      notes.push(`${file}：这台电脑改了它，另一边删了它。文件夹里现在是这台电脑改过的版本，重新上传就保留它；要删掉，先删了这个文件再上传`);
      continue;
    }
    const absolute = path.join(repo, ...file.split("/"));
    const info = await lstat(absolute).catch(() => null);
    const bytes = info?.isFile() ? await readFile(absolute).catch(() => null) : null;
    if (bytes && bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) {
      notes.push(`${file}：两边都改了，这类文件没法合并。文件夹里现在是这台电脑上的版本，重新上传就用这一版；要用另一边的，把那份拷过来覆盖后再上传`);
    }
  }
  return notes;
}

/**
 * 一键上传（P-1、P-2，docs/architecture.md 5.3 节）：先把本地的改动 add、commit，再拉取合并远端的（fetch、merge），最后 push。
 * 先提交再拉取：先拉取的话，配了 pull.rebase、两边都有新提交、两台电脑改了同一篇文章时都会失败。
 * 动手之前先确认在分支上、有远端分支，免得生成了提交才失败。
 * 合并冲突时任务记「冲突」并列出冲突文件，不代为解决；改好后重新上传，这次的提交完成那次合并（改回自己的版本、
 * 和本地一样时也要提交，不然合并一直没做完）。写 .git/index 的步骤取消时不中途结束（免得留下 index.lock）。
 */
export async function runUpload(context: JobContext, repo: string, now: () => Date = () => new Date()): Promise<JobOutcome> {
  context.log("info", `内容仓库：${repo}`);
  await requireGitRepo(repo, "内容仓库", "vaultPath");
  await requireUpstream(repo, "内容仓库");
  const leftover = await unresolvedConflicts(repo);
  if (leftover.length > 0) {
    context.result({ conflictFiles: leftover });
    context.log("error", `还有 ${leftover.length} 个文件里留着冲突标记`);
    return { status: "conflict", message: "上次拉取的冲突还没解决（文件里还有冲突标记），请先改好再上传" };
  }

  context.stage("add");
  // 应用写到一半被结束（外部工具的进程被客户端强行结束）留下的临时文件不提交（M5 核查）
  await runGit(context, repo, ["add", "--", ".", `:(exclude,glob)**/*${TEMP_FILE_SUFFIX}`], { killable: false });

  const message = `docs: update ${formatDate(now())}`;
  const merging = await mergeInProgress(repo);
  const committed = merging || (await hasStagedChanges(repo));
  if (committed) {
    context.stage("commit");
    context.result({ commitMessage: message });
    if (merging) {
      context.log("info", "上次拉取的合并还没做完，这次的提交完成它");
    }
    await runGit(context, repo, ["commit", "-m", message], { killable: false });
  } else {
    context.skip("commit");
    context.log("info", "暂存区没有改动，跳过 git commit");
  }

  context.stage("pull");
  await runGit(context, repo, ["fetch"]);
  const merge = await runGit(context, repo, ["merge", "--no-edit", "@{upstream}"], { allowFailure: true, killable: false });
  if (merge.exitCode !== 0) {
    const conflicts = await conflictFiles(repo);
    if (conflicts.length > 0) {
      const notes = await conflictNotes(repo, conflicts);
      context.result({ conflictFiles: conflicts, ...(notes.length > 0 ? { conflictNotes: notes } : {}) });
      context.log("error", `检测到合并冲突：${conflicts.length} 个文件`);
      notes.forEach((note) => context.log("warn", note));
      return { status: "conflict", message: "git pull 出现冲突，请先解决冲突后再上传" };
    }
    throw commandFailed("git merge", merge);
  }

  const { ahead } = await gitQuery(repo).status();
  if (ahead === 0) {
    context.skip("push");
    context.log("info", "没有要推送的提交");
    return { status: "success", message: "git pull 完成后未检测到仓库变更，任务已结束" };
  }
  const earlier = committed ? 0 : await unpushedCommits(repo);
  context.stage("push");
  await runGit(context, repo, ["push"]);
  if (committed) {
    return { status: "success", message: `上传完成：${message}` };
  }
  return { status: "success", message: earlier > 0 ? `上传完成：推送了之前的 ${earlier} 个提交` : "上传完成：推送了合并的结果" };
}
