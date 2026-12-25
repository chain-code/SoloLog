import path from "node:path";
import type { FileStatusResult } from "simple-git";
import { needsUploadConfirmation, type ChangeEntry, type UploadApproval, type UploadReview } from "../contract/jobs.ts";
import { repositoryId, type Settings } from "../contract/settings.ts";
import { credential, safeJobText } from "../jobs/runner.ts";
import { isErrno } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { inspectFormat } from "../vault/format.ts";
import type { WorkspaceFiles } from "../vault/workspace.ts";
import { changeKind, listChanges } from "./changes.ts";
import { gitQuery, requireGitRepo } from "../git/git.ts";
import { auditObject, inspectFile } from "./scope.ts";
import { uploadTree, stop, type GitTree } from "../git/objects.ts";

export type UploadPlan = Awaited<ReturnType<typeof reviewUpload>>;

/** 有一项失败也等同批 Git 查询退出，不能提前释放仓锁。 */
async function together<T extends readonly unknown[]>(pending: readonly [...T]) {
  await Promise.allSettled(pending);
  return Promise.all(pending);
}

const targetFormat = "%(HEAD)%00%(refname:strip=2)%00%(objectname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(push:remotename)";

function uniqueRemote(remote: string) {
  if (!remote || /[\n\r]/.test(remote) || credential(remote)) stop("推送地址不唯一或含凭据，请核对");
  if (!repositoryId(remote) && !path.isAbsolute(remote)) stop("请核对资料仓库的实际地址和访问权限");
  return remote;
}

function checkedAddress(fetch: string, push: string, settings: Settings) {
  const remote = uniqueRemote(push.trim());
  if (remote !== fetch.trim() || settings.vaultUrl && settings.vaultUrl !== remote) stop("拉取、推送和已绑定的仓库地址不一致");
  if (settings.deployRepoUrl && repositoryId(remote) === repositoryId(settings.deployRepoUrl)) stop("资料与部署仓库不能是同一远端");
  return remote;
}

function activeBranch(branches: string, bound: string) {
  const active = branches.split("\n").find(line => line.startsWith("*"));
  if (!active) stop("资料仓库没有当前分支，请核对分离的 HEAD 或首次提交");
  const [, branch, head, name, ref, pushName] = active.trimEnd().split("\0");
  if (!name || name.startsWith("-") || !ref.startsWith("refs/heads/")) stop("当前分支没有可核对的远端分支（upstream）");
  if (bound && branch !== bound) stop("当前分支与已绑定的分支不一致");
  if (pushName && name !== pushName) stop("当前分支的推送远端与上游不一致");
  return { branch, head, name, ref };
}

/** 指明正在推的分支及其实际上游，不依赖 push.default、默认远端或额外推送规则。 */
export async function targetOf(settings: Settings) {
  const git = gitQuery(settings.vaultPath);
  const branches = await git.raw(["for-each-ref", "--format=" + targetFormat, "refs/heads/"]);
  const { branch, head, name, ref } = activeBranch(branches, settings.vaultBranch);
  const [fetch, push, base, mirror] = await together([
    git.raw(["remote", "get-url", "--all", name]),
    git.raw(["remote", "get-url", "--push", "--all", name]),
    git.revparse(["@{upstream}"]),
    git.getConfig(`remote.${name}.mirror`),
  ]);
  if (mirror.value) stop("请核对镜像推送配置，资料仓库只允许推送一个分支");
  const remote = checkedAddress(fetch, push, settings);
  return { remote, branch, head, name, ref, base: base.trim(), destination: ref.slice("refs/heads/".length) };
}

function splitEntries(files: FileStatusResult[]) {
  const entries: ChangeEntry[] = [];
  for (const item of files) {
    const { path, from, index, working_dir: work } = item;
    if (changeKind(item) === "conflicted") {
      entries.push({ path, kind: "conflicted", scope: "worktree" });
      continue;
    }
    if (index !== "?" && index !== " ") {
      entries.push({ path, from, scope: "index", kind: changeKind({ index, working_dir: " " }) });
    }
    if (work !== " ") {
      entries.push({ path, scope: "worktree", kind: changeKind({ index: work, working_dir: " " }) });
    }
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

async function workingChange(view: UploadReview, entry: ChangeEntry, algorithm: string) {
  if (entry.kind === "deleted") return;
  try {
    return await inspectFile(view.repo, entry.path, view.remote, algorithm, view);
  } catch (error) {
    // 合并冲突可以用删除解决，其他文件在核对中消失须重新审阅。
    if (entry.kind !== "conflicted" || !isErrno(error, "ENOENT")) throw error;
  }
}

/** 索引保留不变项的对象标识，只读本次变更的内容。最终提交以工作区改动覆盖同路径的暂存版。 */
async function changedTree(view: UploadReview, index: GitTree, head: string) {
  const approved = new Map(index);
  const algorithm = head.length === 64 ? "sha256" : "sha1";
  for (const entry of view.entries) {
    const key = entry.path;
    if (entry.scope === "index") {
      const id = index.get(key);
      if (id) await auditObject(view.repo, key, id, "暂存区 " + key, view, view.remote);
      continue;
    }
    const id = await workingChange(view, entry, algorithm);
    if (id) approved.set(key, id);
    else approved.delete(key);
  }
  return approved;
}

async function pendingCommit(view: UploadReview, commit: string) {
  const raw = await gitQuery(view.repo).raw(["show", "-m", "--format=commit:%B", "--raw", "--root", "--no-renames", "--no-abbrev", "-z", commit]);
  const items = raw.split("\0");
  const paths = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const line = items[i].trimStart();
    if (!line.startsWith(":")) {
      if (credential(line)) view.credentials.push("提交说明 " + commit);
      continue;
    }
    const [, mode, , id] = line.split(" ");
    const key = items[++i];
    paths.add(key);
    const label = commit.slice(0, 12) + " " + key;
    if (mode === "000000" || mode === "160000") continue;
    await auditObject(view.repo, key, id, label, view, view.remote);
  }
  view.pending.push({ commit, paths: [...paths] });
}

/** 提交 ID 固定了内容和父提交。合并后只需比对这份范围，不再逐个读取已经确认的文件。 */
export async function uploadRange(settings: Settings) {
  const repo = settings.vaultPath;
  const [, target, { sourceId }] = await together([
    requireGitRepo(repo, "资料仓库", "vaultPath"), targetOf(settings), inspectFormat(repo),
  ]);
  const history = await gitQuery(repo).raw(["rev-list", "--reverse", target.base + ".." + target.head]);
  return { target, sourceId, commits: history.trim().split("\n").filter(Boolean) };
}

/** 审阅和执行分别读取同一份本机资料，不依赖界面提供的路径清单。 */
export async function reviewUpload(files: WorkspaceFiles, settings: Settings, binding = "") {
  const repo = files.root;
  const [{ target, sourceId, commits }, index, status] = await together([
    uploadRange(settings), uploadTree(repo), gitQuery(repo).status(["--untracked-files=all"]),
  ]);
  const entries = splitEntries(status.files);
  const { remote, branch, destination, head } = target;
  const view: UploadReview = { repo, entries, remote, branch, destination, token: "", problems: [], credentials: [], sensitive: [], pending: [], ahead: commits.length };
  const approved = await changedTree(view, index, head);
  for (const commit of commits) await pendingCommit(view, commit);
  view.credentials = [...new Set(view.credentials)];
  view.sensitive = [...new Set(view.sensitive)];
  view.token = sha256Hex(JSON.stringify([repo, binding, sourceId, target, entries, [...index], [...approved], view.credentials, view.sensitive]));
  files.check();
  return { view, target, approved, sourceId };
}

/** 访问范围、上游或资料不完整时仍可查看未上传改动，不发放开始上传所需的摘要。 */
export async function blockedReview(repo: string, error: unknown): Promise<UploadReview> {
  const view = await listChanges(repo);
  const message = safeJobText(error instanceof Error ? error.message : "请核对仓库和上游");
  return { ...view, branch: "", destination: "", remote: "", token: "", credentials: [], sensitive: [], problems: [message], pending: [] };
}

export function approve(view: UploadReview, review?: UploadApproval) {
  if (view.problems.length) stop(view.problems.join("\n"));
  if (!review || review.token !== view.token) stop("资料、分支或待推范围尚未核实或已变化，请刷新后重新核对");
  if (needsUploadConfirmation(view, review.access) && review.confirmedWarnings !== true) stop("请先核对提示并确认继续上传");
}
