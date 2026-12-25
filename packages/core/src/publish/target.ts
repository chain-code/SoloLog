import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import dayjs from "dayjs";
import { repositoryId, type Settings } from "../contract/settings.ts";
import { gitQuery, gitStepEnv, inspectRepo, mergeInProgress, runGit } from "../git/git.ts";
import { assertTree, readTree, stop, type GitTree } from "../git/objects.ts";
import { runStreaming } from "../jobs/process.ts";
import { credential, type JobContext } from "../jobs/runner.ts";
import { sha256Hex } from "../util/hash.ts";
import { pathKey } from "../util/locks.ts";
import { artifacts, digest, priorFiles, transfer, verifyFiles, type Manifest } from "./artifacts.ts";
import { clearReceipt, readReceipt, reconcile, record, type Receipt } from "./receipt.ts";

interface Destination {
  root: string;
  remote: string;
  branch: string;
  identity: string;
}

export interface Target extends Destination {
  head: string;
  files: Manifest;
  recovery?: string;
  prior?: { head: string; files: Manifest };
  tip: string;
  algorithm: string;
  receipt: string;
  pending: Receipt | null;
}

async function directoryId(dir: string) {
  const stat = await lstat(dir);
  if (!stat.isDirectory()) stop("部署根和 .git 必须是独立目录，不允许链接");
  return [pathKey(await realpath(dir)), String(stat.dev), String(stat.ino)];
}

function checkAddress(remote: string, expected: string) {
  if (credential(remote) || /[\r\n]/.test(remote)) stop("请核对部署地址，不允许携带凭据");
  if (expected && remote !== expected) stop("部署推送地址与已绑定的地址不一致");
  if (path.isAbsolute(remote)) return; // 兼容原先只配目录的本地裸仓。
  if (!expected || !repositoryId(remote)) stop("请在站点发布设置中填写并核对部署仓库地址");
}

async function destination(root: string, address: string, branch: string): Promise<Destination> {
  const actual = await inspectRepo(root, "部署仓库", "deployRepoPath");
  const remote = actual.push;
  checkAddress(remote, address);
  const legacy = path.isAbsolute(remote);
  const bound = legacy && !branch ? actual.branch : branch;
  if (actual.branch !== bound) stop("部署分支与绑定不符，请重新核对");
  const git = gitQuery(root);
  const expanded = (await git.raw(["ls-remote", "--get-url", "--", remote])).trim();
  // 显式地址推送还会应用 pushInsteadOf。拒绝匹配实际地址的二次改写，避免送往另一仓。
  const rules = await git.raw(["config", "--null", "--get-regexp", "^url\\..*\\.pushinsteadof$"]);
  const rewrite = rules.split("\0").filter(Boolean).some((rule) => remote.startsWith(rule.slice(rule.indexOf("\n") + 1)));
  if (expanded !== remote || rewrite) stop("部署仓库地址已被 Git 规则改写，请核对");
  const local = legacy ? await localRemote(remote) : null;
  const identity = sha256Hex(JSON.stringify([
    await directoryId(root), await directoryId(path.join(root, ".git")), remote, actual.branch, local,
  ]));
  return { root, remote, branch: actual.branch, identity };
}

async function localRemote(remote: string) {
  const bare = await gitQuery(remote).raw(["rev-parse", "--is-bare-repository"]);
  if (bare.trim() !== "true") stop("本机部署远端必须是独立裸仓库");
  return directoryId(remote);
}

async function checkDestination(target: Target) {
  const actual = await destination(target.root, target.remote, target.branch);
  if (actual.identity !== target.identity) stop("部署根已变化，请重新检查公开范围");
}

/** 只查本次的实际推送地址和目标分支。查不到远端与查到空分支不能混同。 */
async function remoteHead(target: Destination, job?: JobContext) {
  const ref = "refs/heads/" + target.branch;
  const args = ["ls-remote", "--refs", "--", target.remote, ref];
  const result = job
    ? await runGit(job, target.root, args, { allowFailure: true })
    : await runStreaming("git", args, { cwd: target.root, env: gitStepEnv(), signal: AbortSignal.timeout(15000) });
  if (result.exitCode !== 0) stop("未能核实部署远端，请核对网络、目标分支和访问权限");
  const rows = result.stdout.trim();
  if (!rows) return "";
  const [id, name] = rows.split("\t");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id) || name !== ref) stop("部署远端返回了未知的提交，请先核实");
  return id;
}

async function localHead(target: Destination) {
  const ref = "refs/heads/" + target.branch;
  const rows = await gitQuery(target.root).raw(["for-each-ref", "--format=%(refname) %(objectname)", ref]);
  for (const line of rows.split("\n")) {
    if (line.startsWith(ref + " ")) return line.split(" ")[1].trim();
  }
  return "";
}

/** 删除影响只读本机部署身份与分支，不发起远端请求。 */
export async function localPublication(settings:Settings) {
  const target = await destination(settings.deployRepoPath,settings.deployRepoUrl,settings.deployBranch);
  return {...target,head:await localHead(target)};
}

async function checkParent(root: string, head: string, base: string) {
  if (!head) stop("没有可核实的部署提交");
  const parents = await gitQuery(root).raw(["rev-list", "--parents", "-n", "1", head]);
  if (parents.trim() !== [head, base].filter(Boolean).join(" ")) stop("实际部署提交的父提交与核准基线不一致");
}

async function indexTree(root: string) {
  if (await mergeInProgress(root) || await gitQuery(root).raw(["ls-files", "-uz"])) stop("部署仓库存在未完成的合并或冲突");
  return readTree(root);
}

async function baseTree(root: string, head: string): Promise<GitTree> {
  return head ? readTree(root, head) : new Map();
}

function checkedIndex(base: GitTree, index: GitTree, approved?: GitTree) {
  for (const name of new Set([...base.keys(), ...index.keys()])) {
    const id = index.get(name);
    if (id === base.get(name)) continue;
    if (!approved || id !== approved.get(name)) stop("部署暂存区有未审改动，请核对 " + name);
  }
}

/** PUB-02 预览也核实实际远端。只接受干净工作树，或上次中断且逐项核实过的同批产物。 */
export async function deployment(settings: Settings, dataDir: string): Promise<Target> {
  const dest = await destination(settings.deployRepoPath, settings.deployRepoUrl, settings.deployBranch);
  const { root, remote, identity } = dest;
  if (settings.vaultUrl && repositoryId(remote) === repositoryId(settings.vaultUrl)) stop("资料仓库和部署仓库不能是同一远端");
  const receipt = path.join(dataDir, "publish", "pending-" + sha256Hex(pathKey(root)) + ".json");
  const pending = await readReceipt(receipt);
  const head = await localHead(dest);
  const algorithm = (await gitQuery(root).raw(["rev-parse", "--show-object-format"])).trim();
  const { files, objects } = await artifacts(root, algorithm, true);
  const tip = await remoteHead(dest);
  const recovery = reconcile(pending, identity, head, tip, digest(files));
  const interrupted = pending && recovery && head === pending.base;
  const base = await baseTree(root, head);
  checkedIndex(base, await indexTree(root), interrupted ? objects : undefined);
  if (!interrupted) assertTree(base, objects, "部署工作树");
  const target = { ...dest, head, files, tip, receipt, pending, algorithm, recovery };
  return { ...target, prior: await priorDeployment(target) };
}

async function priorDeployment({ pending, root, head, tip, algorithm }: Target) {
  if (!pending || head === pending.base) return;
  await checkParent(root, head, pending.base);
  if (tip !== pending.base) return;
  return { head: tip, files: await priorFiles(root, algorithm, await baseTree(root, tip)) };
}

function changedPaths(previous: GitTree, next: GitTree) {
  return [...new Set([...previous.keys(), ...next.keys()])].filter((name) => previous.get(name) !== next.get(name));
}

async function stage(job: JobContext, root: string, objects: GitTree, index: GitTree) {
  assertTree(index, await indexTree(root), "部署暂存区");
  const paths = changedPaths(index, objects);
  while (paths.length) {
    const batch = paths.splice(0, 32);
    await runGit(job, root, ["--literal-pathspecs", "add", "--", ...batch], { killable: false });
  }
  assertTree(objects, await indexTree(root), "部署暂存区");
}

async function commit(job: JobContext, target: Target, objects: GitTree) {
  if (!changedPaths(await baseTree(target.root, target.head), objects).length) {
    job.skip("commit");
    job.log("info", "部署内容无改动，跳过提交");
    return target.head;
  }
  job.stage("commit");
  const message = "docs: update " + dayjs().format("YYYY-MM-DD");
  job.result({ commitMessage: message });
  await runGit(job, target.root, ["commit", "-m", message], { killable: false });
  const head = await localHead(target);
  await checkParent(target.root, head, target.head);
  return head;
}

async function verifyCommit(target: Target, head: string, objects: GitTree) {
  if (!head || await localHead(target) !== head) stop("实际部署提交已变化");
  assertTree(objects, await readTree(target.root, head), "部署提交树");
  assertTree(objects, await indexTree(target.root), "部署暂存区");
  assertTree(objects, (await artifacts(target.root, target.algorithm, true)).objects, "部署工作树");
}

async function push(job: JobContext, target: Target, head: string, delivered: boolean) {
  job.stage("push");
  if (await remoteHead(target, job) !== target.tip) stop("部署远端已变化，请重新核对");
  if (delivered) {
    job.log("info", "已核实上次推送送达，不重复推送");
    return;
  }
  const args = ["push", "--no-follow-tags", "--recurse-submodules=no", "--", target.remote, head + ":refs/heads/" + target.branch];
  const result = await runGit(job, target.root, args, { allowFailure: true });
  if (await remoteHead(target, job) !== head) stop("未核实推送送达，保留本地部署提交，重试前请先核对远端");
  if (result.exitCode && target.tip === head) stop("部署推送失败，远端原有提交不能证明本次命令成功，请核对权限及日志");
}

function matchingReceipt(target: Target, approved: string) {
  const previous = target.recovery ? target.pending : null;
  if (!previous) return;
  if (previous.digest === approved) return previous;
  // 上批已送达、本机尚未记基线时，仍允许明确切换至全站更新的新计划。未送达不可换内容补推。
  if (previous.commit && previous.commit === target.tip) return;
  stop("未完成的部署与本批核准产物清单不一致，请先核实");
}

async function beforeTransfer(target: Target, manifest: Manifest, job: JobContext) {
  const { root, pending, head, identity } = target;
  const files = await artifacts(root, target.algorithm, true);
  verifyFiles(target.files, files.files, "部署工作树");
  const base = await baseTree(root, head);
  const approved = digest(manifest);
  const resume = matchingReceipt(target, approved);
  const index = await indexTree(root);
  checkedIndex(base, index, resume ? files.objects : undefined);
  if (await localHead(target) !== head || await remoteHead(target, job) !== target.tip) stop("部署基线已变化，请重新检查公开范围");
  if (resume) return { index, receipt: resume };
  const receipt = await record(target.receipt, pending, {
    version: 1, plan: job.id, target: identity, base: head, digest: approved, step: "transfer", commit: "",
  });
  return { index, receipt };
}

/** 只接受检查阶段产出的整站清单。执行前、推送前都重检本批授权，绝不触发第二次构建。 */
export async function deliver(job: JobContext, target: Target, output: string, manifest: Manifest, recheck: () => Promise<void>) {
  await recheck();
  await checkDestination(target);
  const { files, objects } = await artifacts(output, target.algorithm);
  verifyFiles(manifest, files, "核准产物");
  job.stage("add");
  const prepared = await beforeTransfer(target, manifest, job);
  let receipt = prepared.receipt;
  const delivered = receipt.commit !== "" && target.tip === receipt.commit;
  await transfer(job, target.root, target.files, output, files);
  await stage(job, target.root, objects, prepared.index);
  if (!receipt.commit) receipt = await record(target.receipt, receipt, { ...receipt, step: "staged" });
  const head = await commit(job, target, objects);
  await recheck();
  await checkDestination(target);
  await verifyCommit(target, head, objects);
  if (!delivered && head !== receipt.base) {
    receipt = await record(target.receipt, receipt, { ...receipt, step: "committed", commit: head });
  }
  await push(job, target, head, delivered);
  target.pending = await record(target.receipt, receipt, { ...receipt, step: "verified", commit: head });
  return head;
}

/** 调用方持久化与该提交绑定的公开基线之后，再清除本批回执。 */
export async function complete(target: Target) {
  if (target.pending) await clearReceipt(target.receipt, target.pending.plan);
}
