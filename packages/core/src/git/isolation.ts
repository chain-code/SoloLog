import { readdir } from "node:fs/promises";
import { AppError } from "../contract/errors.ts";
import { initFormat, inspectFormat, reservedNames } from "../vault/format.ts";
import { gitQuery, requireBranch } from "./git.ts";

const paths = reservedNames.map(name => `:(top,icase)${name}`);

/** IN-01 仅查本地记录，不联网。即使原件已经删除，提交历史仍可能将它发出去。 */
async function checkGit(root: string): Promise<void> {
  if (!(await readdir(root)).some(name => name.toLowerCase() === ".git")) return;
  const git = gitQuery(root);
  if (await git.raw(["ls-files", "-z", "--", ...paths])) {
    throw new AppError("conflict", "暂存区有新格式资料，旧上传和旧发布已暂停，请先核对");
  }
  // 新仓库可能还没有首次提交。已拉取但未合并的上游也必须核对，避免另一台电脑再次启用。
  const branch = await requireBranch(root, "资料仓库");
  const tips = await git.raw(["for-each-ref", "--format=%(objectname) %(upstream)", "refs/heads/" + branch]);
  if (!tips.trim()) return;
  const refs = tips.trim().split(/\s+/);
  if (await git.raw(["rev-list", "--max-count=1", "--full-history", ...refs, "--", ...paths])) {
    throw new AppError("conflict", "提交历史有新格式资料，旧上传和旧发布已暂停，请先核对");
  }
}

export async function excludeBackup(root: string) {
  const names = await readdir(root);
  if (names.some(name => /^\.?hindsight\.zip(?:\..*\.sololog-tmp)?$/i.test(name))) {
    throw new AppError("conflict", "目录含记忆包，旧发布无法隔离，请使用隔离站点发布");
  }
}

/** 阶段 2 只允许纯旧文库沿用旧交付，不能靠构建后再查或只排除工作区文件。 */
export async function requireLegacyDelivery(root: string): Promise<void> {
  const { sourceId, problem } = await inspectFormat(root);
  if (sourceId || problem) {
    const reason = sourceId ? "资料仓库已启用新格式" : problem;
    throw new AppError("conflict", reason + "，旧上传和旧发布已暂停");
  }
  await excludeBackup(root);
  await checkGit(root);
}

/** IN-01 由宿主确认各台设备的旧入口均已停用或受控，仓锁内调用。 */
export async function enableFormat(root: string, check: () => void = () => {}): Promise<string> {
  const { sourceId, problem } = await inspectFormat(root);
  if (problem) throw new AppError("conflict", problem);
  if (sourceId) return sourceId;
  await checkGit(root);
  return initFormat(root, check);
}
