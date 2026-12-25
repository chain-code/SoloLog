import { lstat } from "node:fs/promises";
import path from "node:path";
import type { FileStatusResult } from "simple-git";
import type { ChangeEntry, UploadApproval, UploadReview } from "../contract/jobs.ts";
import { repositoryId, type Settings } from "../contract/settings.ts";
import { credential, safeJobText } from "../jobs/runner.ts";
import { isErrno, isTempFile } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { inspectFormat } from "../vault/format.ts";
import { locationKey, locationSchema } from "../vault/locations.ts";
import { relativeName, type WorkspaceFiles } from "../vault/workspace.ts";
import { changeKind, listChanges } from "./changes.ts";
import { gitQuery, requireGitRepo } from "../git/git.ts";
import { allowedPath, auditObject, inspectFile, originalFiles } from "./scope.ts";
import { readBlob, readTree, stop, type GitTree } from "../git/objects.ts";

export type Inventory = (files: WorkspaceFiles) => Promise<string[]>;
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
    if (isTempFile(path)) continue;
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

async function exists(root: string, key: string) {
  return lstat(path.join(root, key)).then(stat => {
    if (stat.isSymbolicLink()) stop(key + " 是符号链接，已停止上传");
    return true;
  }).catch((error: unknown) => {
    if (isErrno(error, "ENOENT")) return false;
    throw error;
  });
}

async function originalPaths(root: string) {
  const result = [];
  for (const key of originalFiles) {
    if (await exists(root, key)) result.push(key);
  }
  return result;
}

async function managedPaths(files: WorkspaceFiles, inventory: Inventory) {
  const [format, names, paths] = await together([inspectFormat(files.root), originalPaths(files.root), inventory(files)]);
  if (format.problem) stop(format.problem);
  if (!names.includes("_index.md")) stop("缺少资料仓库首页 _index.md");
  return { keys: [...new Set([...names, ...paths])].sort(), sourceId: format.sourceId };
}

async function originals(files: WorkspaceFiles, keys: string[], index: GitTree, view: UploadReview, head: string) {
  const approved: GitTree = new Map();
  const visible = new Set([...index.keys(), ...view.entries.map(item => item.path)]);
  for (const key of keys) {
    if (!allowedPath(key)) {
      view.problems.push("资料范围外文件 " + key);
      continue;
    }
    if (!visible.has(key)) view.problems.push("Git 忽略了原件，请核对 " + key);
    const id = await inspectFile(files.root, key, view.remote, head.length === 64 ? "sha256" : "sha1", view);
    approved.set(key, id);
  }
  return approved;
}

function checkEntries(view: UploadReview, approved: GitTree) {
  for (const entry of view.entries) {
    if (!allowedPath(entry.path) || entry.from && !allowedPath(entry.from)) {
      view.problems.push("范围外文件 " + (entry.from ?? entry.path));
    }
    if (entry.scope === "worktree" && entry.kind !== "deleted" && !approved.has(entry.path)) {
      view.problems.push("未登记的资料 " + entry.path);
    }
  }
}

async function inspectIndex(view: UploadReview, index: GitTree, approved: GitTree, prior: GitTree) {
  checkEntries(view, approved);
  for (const [key, id] of index) {
    if (!approved.has(key) && (!prior.has(key) || await exists(view.repo, key))) {
      view.problems.push("暂存区含未登记文件 " + key);
    }
    if (approved.get(key) !== id) await auditObject(view.repo, key, id, "暂存区 " + key, view, view.remote);
  }
}

interface Owners { tree?: GitTree; tools?: Map<string, string> }

/** RES-01 只读取当前待推提交中的位置索引，后续移位、删除不改变历史归属。 */
async function toolLocations(repo: string, tree: GitTree) {
  const result = new Map<string, string>();
  for (const [name, blob] of tree) {
    if (!name.startsWith(".solobase/locations/tools/")) continue;
    const entry = locationSchema.parse(JSON.parse((await readBlob(repo, blob)).toString("utf8")));
    if (locationKey("tools", entry.id) !== name || !entry.path.startsWith("tools/") || result.has(entry.path)) {
      stop("待推工具索引的归属不唯一");
    }
    result.set(relativeName(entry.path), entry.id);
  }
  return result;
}

function toolOwner(tree: GitTree, locations: Map<string, string>, key: string, id: string, relative: string) {
  const matches = [...locations].filter(([dir]) => key.startsWith(dir + "/"));
  if (matches.length > 1) stop("待推工具包存在嵌套");
  if (matches.length) {
    const [dir, owner] = matches[0];
    if (!tree.has(dir + "/tool.yaml")) stop("待推工具包缺少定义");
    return { id: owner, relative: key.slice(dir.length + 1) };
  }
  if (tree.has(`.solobase/locations/tools/${id}.json`)) return;
  return { id, relative };
}

async function manifest(repo: string, tree: GitTree, owners: Owners, match: RegExpExecArray) {
  const [key, type, first, rest] = match;
  const item = type === "tools"
    ? toolOwner(tree, owners.tools ??= await toolLocations(repo, tree), key, first, rest)
    : { id: first, relative: rest };
  if (!item) return;
  const record = type === "inbox" ? `inbox/${item.id}/draft.json` : `.solobase/${type}/${item.id}.json`;
  const owner = tree.get(record);
  if (!owner) return;
  const definition = type === "tools" ? item.relative === "tool.yaml"
    : ["draft.json", "SKILL.md", "tool.yaml", "agent.yaml", "workflow.yaml", "instructions.md"].includes(item.relative);
  const name = type === "inbox" ? item.relative.replace(/^files\//, "") : item.relative;
  return { owner, definition, name };
}

/** 已删除的包内原件在当前清单中找不到，必须能从原提交的管理记录核实其归属。 */
async function checkOwner(view: UploadReview, commit: string, key: string, label: string, owners: Owners) {
  const match = /^(inbox|skills|tools|workflows|agents)\/([^/]+)\/(.+)$/.exec(key);
  if (!match) return;
  const tree = owners.tree ??= await readTree(view.repo, commit);
  try {
    const record = await manifest(view.repo, tree, owners, match);
    if (!record) {
      view.problems.push("待推原件缺少归属记录 " + label);
      return;
    }
    if (record.definition) return;
    const raw = await readBlob(view.repo, record.owner);
    const data = JSON.parse(raw.toString("utf8"));
    if (!data.files?.some((item: { path: string }) => item.path === record.name)) view.problems.push("待推原件未经登记 " + label);
  } catch {
    // JSON.parse 的异常可能带有原文，不向任务面板转发。
    view.problems.push("无法核验归属 " + label);
  }
}

async function pendingCommit(view: UploadReview, commit: string, approved: GitTree) {
  const raw = await gitQuery(view.repo).raw(["show", "-m", "--format=commit:%B", "--raw", "--root", "--no-renames", "--no-abbrev", "-z", commit]);
  const items = raw.split("\0");
  const paths = new Set<string>();
  const owners: Owners = {};
  for (let i = 0; i < items.length; i++) {
    const line = items[i].trimStart();
    if (!line.startsWith(":")) {
      if (credential(line)) view.problems.push("提交说明含疑似凭据 " + commit);
      continue;
    }
    const [, mode, , id] = line.split(" ");
    const key = items[++i];
    paths.add(key);
    const label = commit.slice(0, 12) + " " + key;
    if (!allowedPath(key) || !/^(?:100644|100755|000000)$/.test(mode)) view.problems.push("待推历史有范围外文件 " + label);
    if (mode === "000000" || approved.get(key) === id) continue;
    if (!approved.has(key)) await checkOwner(view, commit, key, label, owners);
    await auditObject(view.repo, key, id, label, view, view.remote);
  }
  view.pending.push({ commit, paths: [...paths] });
}

async function inspectHistory(view: UploadReview, approved: GitTree, base: string, head: string) {
  const history = await gitQuery(view.repo).raw(["rev-list", "--reverse", base + ".." + head]);
  for (const commit of history.trim().split("\n").filter(Boolean)) await pendingCommit(view, commit, approved);
  view.ahead = view.pending.length;
}

/** 审阅和执行分别读取同一份本机资料，不依赖界面提供的路径清单。 */
export async function reviewUpload(files: WorkspaceFiles, settings: Settings, inventory: Inventory, binding = "") {
  const repo = files.root;
  const git = gitQuery(repo);
  const [, target, index, status, headTree, { keys, sourceId }] = await together([
    requireGitRepo(repo, "资料仓库", "vaultPath"), targetOf(settings), readTree(repo),
    git.status(["--untracked-files=all"]), readTree(repo, "HEAD"), managedPaths(files, inventory),
  ]);
  const entries = splitEntries(status.files);
  if (!sourceId && headTree.has(".solobase/format.json")) stop("缺少已启用资料源的 .solobase/format.json");
  const { remote, branch, destination, head, base } = target;
  const view: UploadReview = { repo, entries, remote, branch, destination, token: "", problems: [], sensitive: [], pending: [], ahead: 0 };
  const approved = await originals(files, keys, index, view, head);
  await inspectIndex(view, index, approved, headTree);
  await inspectHistory(view, approved, base, head);
  view.problems = [...new Set(view.problems)];
  view.sensitive = [...new Set(view.sensitive)];
  view.token = sha256Hex(JSON.stringify([repo, binding, sourceId, target, entries, [...index], [...approved], view.problems, view.sensitive]));
  files.check();
  return { view, target, index, approved, headTree, sourceId };
}

/** 访问范围、上游或资料不完整时仍可查看未上传改动，不发放开始上传所需的摘要。 */
export async function blockedReview(repo: string, error: unknown): Promise<UploadReview> {
  const view = await listChanges(repo);
  const message = safeJobText(error instanceof Error ? error.message : "请核对仓库和上游");
  return { ...view, branch: "", destination: "", remote: "", token: "", sensitive: [], problems: [message], pending: [] };
}

export function approve(view: UploadReview, review?: UploadApproval) {
  if (view.problems.length) stop(view.problems.join("\n"));
  if (!review || review.token !== view.token) stop("资料、分支或待推范围尚未核实或已变化，请刷新后重新核对");
  if (review.access !== "private" && view.sensitive.length) stop("公开仓库不能接收其他私有资料或敏感历史，请核对 " + view.sensitive.join("、"));
}
