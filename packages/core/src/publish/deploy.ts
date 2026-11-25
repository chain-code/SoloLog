import dayjs from "dayjs";
import { AppError } from "../contract/errors.ts";
import { hasStagedChanges, requireBranch, requireGitRepo, runGit } from "../git/git.ts";
import { splitCommandLine } from "../jobs/process.ts";
import type { JobContext, JobOutcome } from "../jobs/runner.ts";
import { isDirectory } from "../util/fsx.ts";
import {
  basePathsOf,
  buildsDrafts,
  checkPrivate,
  configArgs,
  hugoProgram,
  listArgs,
  parsePages,
  privatePages,
  staticDirsOf,
} from "./privateCheck.ts";

export interface PublishInput {
  hugoRoot: string;
  deployRoot: string;
  /** C-4 的构建命令，默认 hugo */
  buildCommand: string;
  now?: () => Date;
}

/** 修改时间的误差：构建开始前这么久以内写的也算这次构建生成的 */
const MTIME_SLACK_MS = 1000;

/**
 * 一键发布（P-4、P-5，docs/architecture.md 5.4 节）：在 Hugo 工程里构建 → 私有检查（hugo list all）→ 部署仓库 add、commit、push。
 * 私有检查不通过时任务失败，不提交、不推送。构建命令带 -D 时连构建都不做：构建出来的私有页面会留在部署仓库里。
 */
export async function runPublish(context: JobContext, input: PublishInput): Promise<JobOutcome> {
  const { hugoRoot, deployRoot } = input;
  const now = input.now ?? (() => new Date());
  if (hugoRoot) context.log("info", `Hugo 工程：${hugoRoot}`);
  if (deployRoot) context.log("info", `部署仓库：${deployRoot}`);
  if (!hugoRoot) {
    throw new AppError("not_configured", "没有设置 Hugo 工程，请先在设置里选择", { setting: "hugoProjectPath" });
  }
  if (!(await isDirectory(hugoRoot))) {
    throw new AppError("not_configured", `Hugo 工程不存在：${hugoRoot}`, { setting: "hugoProjectPath" });
  }
  await requireGitRepo(deployRoot, "部署仓库", "deployRepoPath");
  await requireBranch(deployRoot, "部署仓库");
  const commandLine = input.buildCommand.trim() || "hugo";
  const argv = splitCommandLine(commandLine);
  const [program, ...args] = argv;
  if (!program) {
    throw new AppError("not_configured", "构建命令是空的，请先在设置里填写", { setting: "buildCommand" });
  }
  if (buildsDrafts(argv)) {
    return { status: "failed", message: "构建命令会把私有文章构建进站点" };
  }

  context.stage("build");
  const builtAfter = Date.now() - MTIME_SLACK_MS;
  await context.run(program, args, { cwd: hugoRoot, display: commandLine });

  context.stage("check");
  const hugo = hugoProgram(argv);
  const listing = await context.run(hugo, listArgs(argv), { cwd: hugoRoot, quietStdout: true });
  const pages = parsePages(listing.stdout);
  // 站点地址带子路径时（GitHub 项目页），页面文件的位置不带这一段；取不到 baseURL 时两种位置都查
  const config = await context.run(hugo, configArgs(argv), { cwd: hugoRoot, quietStdout: true, allowFailure: true });
  const basePaths = basePathsOf(config.exitCode === 0 ? config.stdout : "", pages);
  const privates = privatePages(pages);
  const inherited = privates.filter((page) => page.reason === "section").length;
  const rendered = pages.filter((page) => page.permalink).length;
  context.log("info", `Hugo 列出了 ${rendered} 个页面，其中私有的 ${privates.length} 篇${inherited ? `（${inherited} 篇在私有目录里）` : ""}`);
  const check = await checkPrivate({
    deployRoot,
    pages: privates,
    builtAfter,
    basePaths,
    staticDirs: await staticDirsOf(hugoRoot, config.exitCode === 0 ? config.stdout : ""),
    checkCancelled: context.checkCancelled,
  });
  context.result({ privateCheck: check });
  if (check.findings.length > 0) {
    for (const finding of check.findings) {
      for (const file of finding.files) {
        context.log("error", `${finding.title}：${file.file}（${file.fresh ? "这次构建生成的" : "以前留下的"}）`);
      }
    }
    return { status: "failed", message: `${check.findings.length} 篇私有文章还在部署仓库里，已中止发布` };
  }
  context.log("success", `私有检查通过：${privates.length} 篇私有文章都不在站点里`);

  context.stage("add");
  await runGit(context, deployRoot, ["add", "."], { killable: false });

  const message = `docs: update ${dayjs(now()).format("YYYY-MM-DD")}`;
  const staged = await hasStagedChanges(deployRoot);
  if (staged) {
    context.stage("commit");
    context.result({ commitMessage: message });
    await runGit(context, deployRoot, ["commit", "-m", message], { killable: false });
  } else {
    context.skip("commit");
    context.log("info", "暂存区没有改动，跳过 git commit");
  }

  context.stage("push");
  await runGit(context, deployRoot, ["push"]);
  return { status: "success", message: staged ? `发布完成：${message}` : "发布完成：无改动需要提交，已执行构建与 git push" };
}
