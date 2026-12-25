import path from "node:path";
import dayjs from "dayjs";
import { AppError, errorMessage } from "../contract/errors.ts";
import { hasStagedChanges, requireBranch, requireGitRepo, runGit } from "../git/git.ts";
import { excludeBackup, requireLegacyDelivery } from "../git/isolation.ts";
import { commandNotFound, resolveProgram, runStreaming, splitCommandLine } from "../jobs/process.ts";
import type { JobContext, JobOutcome } from "../jobs/runner.ts";
import { fieldError } from "../settings/vaultCheck.ts";
import { SITE_VERSIONS, verifyTheme } from "../site/bundle.ts";
import { isDirectory, isFile } from "../util/fsx.ts";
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
  vaultRoot?: string;
  hugoRoot: string;
  deployRoot: string;
  /** C-4 的构建命令，默认 hugo */
  buildCommand: string;
  now?: () => Date;
}

/** 修改时间的误差：构建开始前这么久以内写的也算这次构建生成的 */
const MTIME_SLACK_MS = 1000;

/** CFG-03 只运行 Hugo 构建。工程、主题和输出目录不能由参数替换。 */
export function buildArgs(command: string): string[] {
  const argv = splitCommandLine(command);
  if (!argv[0]) throw fieldError("buildCommand", "构建命令不能为空");
  if (buildsDrafts(argv)) {
    throw fieldError("buildCommand", "构建命令会把私有文章构建进站点");
  }
  const redirected = /^--(?:source|config|configDir|contentDir|themesDir|theme|destination|publishDir|environment)(?:=|$)|^-[^-]*[scdte]/;
  if (hugoProgram(argv) !== argv[0] || argv.slice(1).some((arg) => !arg.startsWith("-") || redirected.test(arg))) {
    throw fieldError("buildCommand", "请使用 Hugo 构建命令，不能直接部署或指定其他工程、主题和输出目录");
  }
  return argv;
}

/** CFG-03 不执行构建，也不加载工程提供的脚本。只向选定的 Hugo 询问版本。 */
export async function checkSite(input: PublishInput, themePath: string, branch: string) {
  const [program] = buildArgs(input.buildCommand);
  const info: string[] = [];
  const problems: string[] = [];
  if (!(await isHugoProject(input.hugoRoot))) problems.push("请选择含 Hugo 配置的工程目录");
  if (!branch) problems.push("请填写部署仓库目录和部署仓库地址");
  else info.push("部署分支 " + branch);
  await checkHugo(program, input.hugoRoot || process.cwd(), info, problems);
  try {
    const theme = await verifyTheme(themePath);
    info.push("SoloBase " + theme.version + " · Hextra " + theme.hextra);
  } catch (error) {
    problems.push("主题包检查失败，" + errorMessage(error));
  }
  const ok = problems.length === 0;
  return { ok, message: [...info, ...problems, ...(ok ? ["版本与主题包匹配"] : [])].join("\n") };
}

async function checkHugo(program: string, cwd: string, info: string[], problems: string[]) {
  try {
    const resolved = await resolveProgram(program, undefined, cwd);
    if (!resolved) throw commandNotFound(program);
    info.push(resolved);
    const { exitCode, stdout } = await runStreaming(resolved, ["version"], { cwd, signal: AbortSignal.timeout(10_000) });
    const actual = stdout.split(/\r?\n/)[0].trim();
    if (actual) info.push(actual);
    if (exitCode || !compatibleHugo(actual, SITE_VERSIONS.hugo)) problems.push("需要 Hugo " + SITE_VERSIONS.hugo);
  } catch (error) {
    problems.push(errorMessage(error) + "，需要 Hugo " + SITE_VERSIONS.hugo);
  }
}

async function isHugoProject(root: string) {
  if (!root) return false;
  if (await isDirectory(path.join(root, "config"))) return true;
  for (const name of ["hugo", "config"]) {
    for (const suffix of ["toml", "yaml", "yml", "json"]) {
      if (await isFile(path.join(root, name + "." + suffix))) return true;
    }
  }
  return false;
}

export function compatibleHugo(output: string, target: string) {
  const [version, variant] = target.split("+");
  const build = /^hugo\s+(v\d+\.\d+\.\d+)(?:-[\w.-]+)?((?:\+[\w.-]+)+)(?:\s|$)/i.exec(output);
  return build?.[1] === version && build[2].split("+").includes(variant);
}

/** IN-01 切库不会改变 Hugo 工程的挂载，content 仍可能指向上一个资料根。 */
async function checkLegacyInputs({ vaultRoot, hugoRoot }: PublishInput): Promise<void> {
  if (vaultRoot) await requireLegacyDelivery(vaultRoot);
  const content = path.join(hugoRoot, "content");
  if (await isDirectory(content)) await requireLegacyDelivery(content);
}

/** 旧发布会暂存整个部署目录。公开检查和记忆包隔离必须先于 git add。 */
async function checkLegacyOutput(context: JobContext, { hugoRoot, deployRoot }: PublishInput,
  argv: string[], builtAfter: number): Promise<JobOutcome | undefined> {
  context.stage("check");
  await excludeBackup(deployRoot);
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
  return undefined;
}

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
  const commandLine = input.buildCommand.trim();
  const argv = buildArgs(commandLine);
  const [program, ...args] = argv;

  await checkLegacyInputs(input);
  context.stage("build");
  const builtAfter = Date.now() - MTIME_SLACK_MS;
  await context.run(program, args, { cwd: hugoRoot, display: commandLine });

  const failure = await checkLegacyOutput(context, input, argv, builtAfter);
  if (failure) return failure;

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
