import { promises as fs } from "node:fs";
import path from "node:path";
import type { VaultStatus } from "../contract/vault.ts";
import { isDirectory, isFile, statOrNull } from "../util/fsx.ts";

/**
 * 其余的路径设置（C-1）：没填就是空串；填了要是完整的路径、存在的目录。
 * create 为真时（备份目录）不存在就建好。不合格时返回原因。
 */
export async function checkFolderSetting(
  value: string,
  label: string,
  options: { create?: boolean } = {},
): Promise<{ ok: true; path: string } | { ok: false; problem: string }> {
  const trimmed = value.trim();
  if (!trimmed) {
    return { ok: true, path: "" };
  }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, problem: `${label}要填完整的路径：${trimmed}` };
  }
  const resolved = path.resolve(trimmed);
  const stat = await statOrNull(resolved);
  if (!stat && options.create) {
    try {
      await fs.mkdir(resolved, { recursive: true });
      return { ok: true, path: resolved };
    } catch {
      return { ok: false, problem: `${label}不存在，也建不了：${resolved}` };
    }
  }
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
