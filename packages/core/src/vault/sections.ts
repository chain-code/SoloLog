import { promises as fs } from "node:fs";
import path from "node:path";
import { AppError } from "../contract/errors.ts";
import { cleanName } from "../contract/names.ts";
import type { DocPropsPatch, SectionStats } from "../contract/vault.ts";
import { isInsideRoot } from "./paths.ts";
import { editFields, exists, propsToFields, resolveSectionDir, sameFile, type VaultContext, writeVaultFile } from "./docs.ts";
import { isIgnoredPath } from "./watcher.ts";

const INDEX = "_index.md";

/** 应用新建的目录页只写 title、weight（docs/architecture.md 2.2 节）；标题里的 \ 和 " 转义 */
export function sectionIndexContent(title: string, eol = "\n"): string {
  const escaped = title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return ["---", `title: "${escaped}"`, "weight: 1", "---", ""].join(eol);
}

function folderName(name: string): string {
  const folder = cleanName(name);
  if (!folder) {
    throw new AppError("bad_request", "文件名无效");
  }
  return folder;
}

/** 新建目录（L-11）：文件夹名按通用规则 5 整理，同时生成目录页（title 是填的名称）。parent 为 "" 时建在 docs/ 第一层 */
export async function createSection(context: VaultContext, parentPath: string, name: string): Promise<{ path: string }> {
  const folder = folderName(name);
  const parent = await resolveSectionDir(context.vaultRoot, parentPath);
  const dir = path.join(parent.dir, folder);
  if (await exists(dir)) {
    throw new AppError("conflict", "同一层已有同名目录");
  }
  await fs.mkdir(dir);
  await writeVaultFile(context, path.join(dir, INDEX), sectionIndexContent(name.trim() || folder));
  return { path: path.posix.join(parent.relative, folder) };
}

async function requireSection(context: VaultContext, sectionPath: string): Promise<{ dir: string; relative: string }> {
  const section = await resolveSectionDir(context.vaultRoot, sectionPath);
  if (!section.relative) {
    throw new AppError("bad_request", "docs 目录本身不能这样操作");
  }
  return section;
}

/** 文件夹改名或挪地方：记下里面每个文件的新旧位置，免得监听当成外部改动；失败时收回记号 */
async function moveFolder(context: VaultContext, from: string, to: string): Promise<void> {
  const files = await listFiles(from);
  const noted: string[] = [];
  for (const file of files) {
    const moved = path.join(to, path.relative(from, file));
    context.watcher?.noteRemoval(file);
    context.watcher?.noteWrite(moved, await fs.readFile(file));
    noted.push(file, moved);
  }
  try {
    await fs.rename(from, to);
  } catch (error) {
    noted.forEach((file) => context.watcher?.forget(file));
    throw error;
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

/** 重命名目录（L-11）：改的是文件夹名；同层已有同名文件夹时报 conflict。返回新路径 */
export async function renameSection(context: VaultContext, sectionPath: string, name: string): Promise<{ path: string }> {
  const section = await requireSection(context, sectionPath);
  const folder = folderName(name);
  const target = path.join(path.dirname(section.dir), folder);
  if (target === section.dir) {
    return { path: section.relative };
  }
  if ((await exists(target)) && !(await sameFile(section.dir, target))) {
    throw new AppError("conflict", "同一层已有同名目录");
  }
  await moveFolder(context, section.dir, target);
  return { path: path.posix.join(path.posix.dirname(section.relative), folder).replace(/^\.\//, "") };
}

/** 移动目录（L-11）：连同里面的内容移到目标目录下；不能移到它自己或它的下层；目标处已有同名文件夹时报 conflict */
export async function moveSection(context: VaultContext, sectionPath: string, parentPath: string): Promise<{ path: string }> {
  const section = await requireSection(context, sectionPath);
  const parent = await resolveSectionDir(context.vaultRoot, parentPath);
  if (isInsideRoot(section.dir, parent.dir)) {
    throw new AppError("bad_request", "不能把目录移到它自己或它的下层目录里");
  }
  const name = path.basename(section.dir);
  const target = path.join(parent.dir, name);
  if (path.dirname(section.dir) === parent.dir) {
    return { path: section.relative };
  }
  if (await exists(target)) {
    throw new AppError("conflict", "目标处已有同名目录");
  }
  await moveFolder(context, section.dir, target);
  return { path: path.posix.join(parent.relative, name) };
}

/** 目录里有几篇文章、几个子目录（L-11 删除前的确认）；目录页不算文章，. 开头的不算 */
export async function sectionStats(context: VaultContext, sectionPath: string): Promise<SectionStats> {
  const section = await requireSection(context, sectionPath);
  const entries = await fs.readdir(section.dir, { withFileTypes: true, recursive: true });
  let articles = 0;
  let sections = 0;
  for (const entry of entries) {
    const relative = path.relative(section.dir, path.join(entry.parentPath, entry.name));
    if (relative.split(path.sep).some((part) => isIgnoredPath(part))) {
      continue;
    }
    if (entry.isDirectory()) {
      sections += 1;
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md") && entry.name !== INDEX) {
      articles += 1;
    }
  }
  return { articles, sections };
}

/** 删除目录（L-11）：整个移到系统回收站 */
export async function trashSection(context: VaultContext, sectionPath: string): Promise<void> {
  const section = await requireSection(context, sectionPath);
  const trash = context.platform.trash;
  if (!trash) {
    throw new AppError("bad_request", "这里不能删除文件");
  }
  const files = await listFiles(section.dir);
  files.forEach((file) => context.watcher?.noteRemoval(file));
  try {
    await trash(section.dir);
  } catch (error) {
    files.forEach((file) => context.watcher?.forget(file));
    throw error;
  }
}

/**
 * 改目录属性（L-12）：只改目录页里标题、排序、默认展开、默认折叠、私有这几个字段，其余不动；
 * 没有目录页时新建一个（只写 title、weight）再改。version 给了就核对（正在打开着这个目录页时，E-6）。返回新版本号。
 */
export async function setSectionProps(
  context: VaultContext,
  sectionPath: string,
  patch: DocPropsPatch,
  version?: string,
): Promise<{ version: string }> {
  const section = await requireSection(context, sectionPath);
  const index = path.join(section.dir, INDEX);
  if (version === undefined && !(await exists(index))) {
    await writeVaultFile(context, index, sectionIndexContent(patch.title || path.basename(section.dir)));
  }
  const allowed: DocPropsPatch = {
    title: patch.title,
    weight: patch.weight,
    private: patch.private,
    flat: patch.flat,
    collapse: patch.collapse,
  };
  const title = path.basename(section.dir);
  return { version: await editFields(context, index, propsToFields(allowed), version === undefined ? { title } : { title, version }) };
}
