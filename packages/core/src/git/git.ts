import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { simpleGit, type SimpleGit } from "simple-git";
import { AppError } from "../contract/errors.ts";
import { commandEnv, commandNotFound, resolveProgram, runStreaming } from "../jobs/process.ts";
import type { JobContext, RunCommandOptions } from "../jobs/runner.ts";
import { isDirectory } from "../util/fsx.ts";
import { pathKey } from "../util/locks.ts";

/** 中文文件名在 git 的输出里原样显示，不转成 \346\226\207 这样的八进制 */
const GIT_CONFIG = ["core.quotepath=false"];

// 查询（git status）默认会顺手刷新 .git/index，要拿 index.lock：用户同时在终端里跑 git 时会撞上
// 「index.lock 已存在」。和 VS Code 一样关掉这种可有可无的锁，查询就只读了（写的命令照常加锁）
process.env.GIT_OPTIONAL_LOCKS ??= "0";

/**
 * 查询用的 git（status、diff、冲突文件，docs/architecture.md 5.2 节），交给 simple-git 解析。
 * 不另传环境变量：simple-git 发现传进来的环境里有 EDITOR、GIT_EDITOR、GIT_SSH_COMMAND 这类变量就拒绝执行，
 * 这些在开发者的电脑上很常见；继承来的 GIT_* 变量它默认删掉，GIT_OPTIONAL_LOCKS 用 allowEnvironment 留下。
 */
export function gitQuery(dir: string): SimpleGit {
  return simpleGit({
    baseDir: dir,
    config: GIT_CONFIG,
    maxConcurrentProcesses: 4,
    trimmed: false,
    allowEnvironment: ["GIT_OPTIONAL_LOCKS"],
  });
}

/**
 * 执行任务步骤（add、commit、fetch、merge、push）用的环境：要输密码时直接失败，不会卡住（GIT_TERMINAL_PROMPT=0）；
 * 合并时不打开编辑器。SSH 免密照旧靠用户自己的配置。
 */
export function gitStepEnv(): NodeJS.ProcessEnv {
  return commandEnv({ GIT_TERMINAL_PROMPT: "0", GIT_MERGE_AUTOEDIT: "no" });
}

/**
 * 在任务里跑一条 git 命令：日志里显示 `git <参数>`，实际执行时带上 -c core.quotepath=false。
 * killable 为假的（写 .git/index 的）取消时不中途结束（docs/architecture.md 5.2 节）。
 */
export function runGit(
  context: JobContext,
  repo: string,
  args: string[],
  options: Pick<RunCommandOptions, "allowFailure" | "killable"> = {},
) {
  return context.run("git", [...GIT_CONFIG.flatMap((item) => ["-c", item]), ...args], {
    cwd: repo,
    env: gitStepEnv(),
    stderrProgress: args.includes("--progress"),
    display: `git ${args.map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg)).join(" ")}`,
    ...options,
  });
}

/**
 * 检查一个仓库能不能用（P-1、P-4）：设置了、目录存在、装了 git、就是一个 git 仓库的根目录。
 * 只在某个上层仓库里面（比如家目录下的 dotfiles 仓库）不算：不然上传会把文章推到那个上层仓库。
 * 没设置、不存在时报 not_configured（details.setting 指向设置项），提示去设置。
 */
export async function requireGitRepo(dir: string, label: string, setting: string): Promise<void> {
  if (!dir) {
    throw new AppError("not_configured", `没有设置${label}，请先在设置里选择`, { setting });
  }
  if (!(await isDirectory(dir))) {
    throw new AppError("not_configured", `${label}不存在：${dir}`, { setting });
  }
  if (!(await resolveProgram("git"))) {
    throw commandNotFound("git");
  }
  let top: string | null = null;
  try {
    if (await gitQuery(dir).checkIsRepo()) {
      top = (await gitQuery(dir).revparse(["--show-toplevel"])).trim();
    }
  } catch (error) {
    throw new AppError("bad_request", `${label}没法用 git 打开：${error instanceof Error ? error.message.trim() : String(error)}`);
  }
  if (!top) {
    throw new AppError("bad_request", `${label}不是 git 仓库：${dir}`);
  }
  const [realTop, realDir] = await Promise.all([realpath(path.resolve(top)).catch(() => top), realpath(dir).catch(() => dir)]);
  if (pathKey(realTop) !== pathKey(realDir)) {
    throw new AppError("bad_request", `${label}不是 git 仓库的根目录：${dir}（它在上层的仓库 ${realTop} 里面）`);
  }
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

async function remoteUrl(git: SimpleGit, remote: string, flags: string[]) {
  if (remote.startsWith("-")) return "";
  const urls = lines(await git.raw(["remote", "get-url", "--all", ...flags, remote]).catch(() => ""));
  return urls.length === 1 ? urls[0] : "";
}

/** CFG-01、CFG-03 按当前分支的 Git 配置查实际地址，不假定远端名为 origin。 */
export async function inspectRepo(dir: string, label: string, field: string, required = true) {
  const git = gitQuery(dir);
  if (!required && !(await git.checkIsRepo().catch(() => false))) {
    return { branch: "", fetch: "", push: "" };
  }
  await requireGitRepo(dir, label, field);
  const branch = await requireBranch(dir, label);
  const config = async (key: string) => (await git.getConfig(key)).value;
  const remotes = await git.getRemotes();
  const fallback = remotes.length === 1 ? remotes[0].name : "origin";
  const fetch = (await config(`branch.${branch}.remote`)) ?? fallback;
  const push = (await config(`branch.${branch}.pushRemote`)) ?? (await config("remote.pushDefault")) ?? fetch;
  return { branch, fetch: await remoteUrl(git, fetch, []), push: await remoteUrl(git, push, ["--push"]) };
}

/** CFG-01 只克隆到用户选择的空目录，不改已有仓库的任何配置。 */
export async function cloneRepo(dir: string, url: string, signal?: AbortSignal): Promise<void> {
  if ((await readdir(dir)).length) {
    throw new AppError("bad_request", "克隆需要一个空目录", { field: "vaultPath" });
  }
  const result = await runStreaming("git", ["clone", "--", url, "."], {
    cwd: dir,
    env: gitStepEnv(),
    ...(signal ? { signal } : {}),
  });
  if (result.exitCode !== 0) {
    throw new AppError("bad_request", "克隆失败，请核对仓库地址、访问权限和网络");
  }
}

/** P-2：合并失败后查冲突的文件（git diff --name-only --diff-filter=U） */
export async function conflictFiles(repo: string): Promise<string[]> {
  try {
    return lines(await gitQuery(repo).diff(["--name-only", "--diff-filter=U"]));
  } catch {
    return [];
  }
}

/**
 * P-1、P-4：要在某个分支上：分离的 HEAD 上生成的提交，切回分支时容易丢。先查清楚再动手，返回分支名。
 */
export async function requireBranch(repo: string, label: string): Promise<string> {
  const branch = (await gitQuery(repo).raw(["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => "")).trim();
  if (!branch) {
    throw new AppError("bad_request", `${label}现在不在任何分支上（分离的 HEAD），请先在 git 里切回分支再试`);
  }
  return branch;
}

/** 上次的合并还没做完（有 MERGE_HEAD）：这次的提交就是完成这次合并（P-2） */
export async function mergeInProgress(repo: string): Promise<boolean> {
  return (await gitQuery(repo).raw(["rev-parse", "-q", "--verify", "MERGE_HEAD"]).catch(() => "")).trim() !== "";
}

/** 冲突文件在暂存区里有哪几份（git ls-files -u）：1 是共同的祖先，2 是这台电脑的，3 是远端的 */
export async function conflictStages(repo: string, file: string): Promise<Set<number>> {
  const output = await gitQuery(repo).raw(["ls-files", "-u", "--", file]).catch(() => "");
  return new Set(lines(output).map((line) => Number(line.split(/\s+/)[2])));
}

/** 这台电脑上还没推送的、不算合并提交的提交有几个（上传完成的提示用） */
export async function unpushedCommits(repo: string): Promise<number> {
  const output = await gitQuery(repo).raw(["rev-list", "--count", "--no-merges", "@{upstream}..HEAD"]).catch(() => "0");
  return Number(output.trim()) || 0;
}

/** 暂存区有没有改动（git diff --cached --name-only） */
export async function hasStagedChanges(repo: string): Promise<boolean> {
  return lines(await gitQuery(repo).diff(["--cached", "--name-only"])).length > 0;
}
