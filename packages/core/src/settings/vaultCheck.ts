import { promises as fs } from "node:fs";
import path from "node:path";
import isPathInside from "is-path-inside";
import type { CommandArgs } from "../contract/commands.ts";
import { AppError } from "../contract/errors.ts";
import { remoteAddress, repositoryId, type Settings } from "../contract/settings.ts";
import type { VaultStatus } from "../contract/vault.ts";
import { isDirectory, isFile, statOrNull } from "../util/fsx.ts";
import { pathKey } from "../util/locks.ts";

/**
 * 其余的路径设置（C-1）：没填就是空串；填了要是完整的路径、存在的目录。不合格时返回原因。
 */
export async function checkFolderSetting(value: string, label: string): Promise<{ ok: true; path: string } | { ok: false; problem: string }> {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, path: "" };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, problem: `${label}要填完整的路径：${trimmed}` };
  }
  const resolved = path.resolve(trimmed);
  const stat = await statOrNull(resolved);
  if (!stat?.isDirectory()) {
    return { ok: false, problem: `${label}不是一个存在的目录：${resolved}` };
  }
  return { ok: true, path: resolved };
}

/** 合格的内容仓库：是一个目录，里面有 docs/ 目录和 _index.md 文件（K-1）。 */
export async function checkVault(vaultPath: string): Promise<VaultStatus> {
  const value = vaultPath.trim();
  if (!value) {
    return { ok: false, path: "", problems: ["还没有设置内容仓库"] };
  }
  if (!path.isAbsolute(value)) {
    return { ok: false, path: value, problems: [`内容仓库要填完整的路径：${value}`] };
  }
  const resolved = path.resolve(value);
  const stat = await statOrNull(resolved);
  if (!stat) {
    return { ok: false, path: resolved, problems: [`找不到这个目录：${resolved}`] };
  }
  if (!stat.isDirectory()) {
    return { ok: false, path: resolved, problems: [`这不是一个目录：${resolved}`] };
  }
  // 记真实路径（大小写、短文件名、链接都换成实际的）：监听报来的路径和写文件时记下的路径才对得上（K-3）
  const real = await fs.realpath(resolved).catch(() => resolved);
  const problems: string[] = [];
  if (!(await isDirectory(path.join(real, "docs")))) {
    problems.push("里面没有 docs 目录");
  }
  if (!(await isFile(path.join(real, "_index.md")))) {
    problems.push("里面没有首页文件 _index.md");
  }
  return { ok: problems.length === 0, path: real, problems };
}

export function fieldError(field: string, message: string): AppError {
  return new AppError("bad_request", message, { field });
}

type Inspect = (dir: string, label: string, field: string, required?: boolean) => Promise<{ branch: string; fetch: string; push: string }>;
type Connection = CommandArgs<"settings.checkVault">;
type Paths = Pick<Settings, "vaultPath" | "hugoProjectPath" | "deployRepoPath">;

function address(value: string, field: string): string {
  const result = remoteAddress.safeParse(value);
  if (!result.success) throw fieldError(field, result.error.issues[0].message);
  return result.data;
}

async function directory(value: string, label: string, field: string) {
  const folder = await checkFolderSetting(value, label);
  if (!folder.ok) throw fieldError(field, folder.problem);
  return folder.path ? fs.realpath(folder.path) : "";
}

/** 对照真实目录，防止符号链接把部署目录带回资料根。 */
function separatePaths({ vaultPath, hugoProjectPath, deployRepoPath }: Paths): void {
  if (!deployRepoPath) return;
  const deploy = pathKey(deployRepoPath);
  function overlaps(dir: string) {
    if (!dir) return false;
    const root = pathKey(dir);
    return root === deploy || isPathInside(root, deploy) || isPathInside(deploy, root);
  }
  if (overlaps(vaultPath)) {
    throw fieldError("deployRepoPath", "部署仓库不能和资料仓库重叠");
  }
  if (overlaps(hugoProjectPath) && deploy !== pathKey(path.join(hugoProjectPath, "public"))) {
    throw fieldError("deployRepoPath", "部署仓库与 Hugo 工程重叠时，只能选工程根目录下的 public 目录");
  }
}

function separateRemotes(vaultUrl: string, deployRepoUrl: string) {
  const source = repositoryId(vaultUrl) ?? vaultUrl;
  if (source && source === (repositoryId(deployRepoUrl) ?? deployRepoUrl)) {
    throw fieldError("deployRepoUrl", "资料仓库和部署仓库不能是同一远端");
  }
}

/** 旧版本地文库没有绑定地址时保留离线读写。一旦绑定，保存与任务都按同一规则复核。 */
function checkBinding(repo: Awaited<ReturnType<Inspect>>, field: "vaultUrl" | "deployRepoUrl", url: string, savedBranch: string) {
  if (!url) return;
  const label = field === "vaultUrl" ? "资料仓库" : "部署仓库";
  const { branch, fetch, push } = repo;
  if (savedBranch && branch !== savedBranch) {
    throw fieldError(field, label + "当前分支 " + branch + " 与已绑定的 " + savedBranch + " 不一致");
  }
  if (field === "vaultUrl" && fetch !== url) throw fieldError(field, "资料仓库的远端地址与填写的地址不一致，请核对当前分支");
  if (push !== url) throw fieldError(field, label + "的推送地址与填写的地址不一致，或没有唯一推送地址");
}

export async function checkSource(input: Connection, current: Settings, inspect: Inspect) {
  const vaultUrl = address(input.vaultUrl, "vaultUrl");
  const status = await checkVault(input.vaultPath);
  if (!status.ok) throw fieldError("vaultPath", status.problems.join("；"));
  const previous = status.path === current.vaultPath && vaultUrl === current.vaultUrl ? current.vaultBranch : "";
  const repo = await inspect(status.path, "资料仓库", "vaultPath", !!vaultUrl);
  checkBinding(repo, "vaultUrl", vaultUrl, previous);
  return { path: status.path, branch: repo.branch };
}

export async function cloneTarget(input: Connection, current: Settings) {
  const url = address(input.vaultUrl, "vaultUrl");
  if (!url) throw fieldError("vaultUrl", "请填写资料仓库地址");
  const dir = await directory(input.vaultPath, "本机目录", "vaultPath");
  if (!dir) throw fieldError("vaultPath", "请选择一个空目录");
  separatePaths({ ...current, vaultPath: dir });
  separateRemotes(url, current.deployRepoUrl);
  const active = current.vaultPath && await fs.realpath(current.vaultPath).catch(() => "");
  if (active && isPathInside(pathKey(dir), pathKey(active))) {
    throw fieldError("vaultPath", "不能克隆到当前资料仓库内");
  }
  return { dir, url };
}

async function checkDeploymentTarget(next: Settings, url: string, inspect: Inspect) {
  if (next.vaultUrl) {
    separateRemotes(next.vaultUrl, url);
  } else if (next.vaultPath) {
    const local = await inspect(next.vaultPath, "资料仓库", "vaultPath", false);
    separateRemotes(local.fetch, url);
    separateRemotes(local.push, url);
  }
}

async function deployment(next: Settings, current: Settings, inspect: Inspect) {
  if (!next.deployRepoPath) {
    if (next.deployRepoUrl) throw fieldError("deployRepoPath", "请填写部署仓库目录");
    return "";
  }
  const previous = next.deployRepoPath === current.deployRepoPath && next.deployRepoUrl === current.deployRepoUrl ? current.deployBranch : "";
  const repo = await inspect(next.deployRepoPath, "部署仓库", "deployRepoPath", !!next.deployRepoUrl);
  checkBinding(repo, "deployRepoUrl", next.deployRepoUrl, previous);
  // 旧版只存路径。即使未补地址，也不能把资料仓库的远端当作发布目标。
  if (repo.push) await checkDeploymentTarget(next, repo.push, inspect);
  return next.deployRepoUrl ? repo.branch : "";
}

export async function checkConnections(patch: CommandArgs<"settings.save">, current: Settings, inspect: Inspect) {
  const next: Partial<Settings> = {};
  const proposed = { ...current, ...patch };
  if (patch.vaultPath !== undefined || patch.vaultUrl !== undefined) {
    const checked = await checkSource(proposed, current, inspect);
    next.vaultUrl = proposed.vaultUrl.trim();
    next.vaultPath = checked.path;
    next.vaultBranch = checked.branch;
  }
  if (patch.hugoProjectPath !== undefined) {
    next.hugoProjectPath = await directory(patch.hugoProjectPath, "Hugo 工程", "hugoProjectPath");
  }
  if (patch.deployRepoPath !== undefined || patch.deployRepoUrl !== undefined) {
    next.deployRepoPath = await directory(proposed.deployRepoPath, "部署仓库", "deployRepoPath");
    next.deployRepoUrl = address(proposed.deployRepoUrl, "deployRepoUrl");
  }
  const effective = { ...current, ...next };
  separatePaths(effective);
  separateRemotes(effective.vaultUrl, effective.deployRepoUrl);
  if (next.deployRepoUrl !== undefined) next.deployBranch = await deployment(effective, current, inspect);
  return next;
}
