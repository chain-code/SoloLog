import { type Dirent, promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { CommandArgs } from "../contract/commands.ts";
import type { FolderImpact } from "../contract/library.ts";
import { sha256Hex } from "../util/hash.ts";
import { docsRoot, exists, moveFile, type VaultContext } from "./docs.ts";
import { isTrue, parseFrontMatterInner } from "./frontMatter.ts";
import { splitFile } from "./frontMatterEdit.ts";
import { isInsideRoot, isMarkdownPath } from "./paths.ts";
import { countEntries, moveFolder, requireSection, trashSection } from "./sections.ts";
import { conflict, invalid } from "./workspace.ts";

const index = "_index.md";
const folded = (name: string) => name.normalize("NFC").toLowerCase();
const isPage = (entry: Dirent) => entry.isFile() && folded(entry.name) === index;
const full = (entry: Dirent) => path.join(entry.parentPath, entry.name);

async function checkedEntries(dir: string) {
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  if (entries.some(entry => !entry.isFile() && !entry.isDirectory())) invalid("目录含链接或特殊文件，请先处理");
  return entries;
}

const visibility = z.object({
  draft: z.union([z.boolean(), z.string().regex(/^(true|false)$/i)]).optional(),
  cascade: z.object({ draft: z.boolean().optional() }).optional(),
});

async function permissions(file: string) {
  const { inner, body } = splitFile(await fs.readFile(file, "utf8"));
  if (inner === null) {
    if (/^(?:---|\+\+\+)(?:\r?\n|$)/.test(body)) return;
    return { own: false, blocks: false };
  }
  const { fields, error } = parseFrontMatterInner(inner);
  const status = visibility.safeParse(fields);
  if (error || !status.success) return;
  const own = isTrue(status.data.draft);
  return { own, blocks: own || status.data.cascade?.draft };
}

async function inherited(parent: string, root: string) {
  for (let dir = parent; isInsideRoot(root, dir); dir = path.dirname(dir)) {
    const file = path.join(dir, index);
    if (!await exists(file)) continue;
    if (!(await fs.lstat(file)).isFile()) invalid("上级目录页不能是链接");
    if ((await permissions(file))?.blocks) return true;
  }
  return false;
}

async function firstPublic(entries: Dirent[], page: Dirent) {
  const protectedDirs: string[] = [];
  const visible: string[] = [];
  for (const entry of entries) {
    if (entry === page || !entry.isFile() || !isMarkdownPath(entry.name)) continue;
    if (!(await permissions(full(entry)))?.own) visible.push(full(entry));
    else if (isPage(entry)) protectedDirs.push(entry.parentPath);
  }
  return visible.find(file => !protectedDirs.some(parent => isInsideRoot(parent, file)));
}

/** 删除目录页会一起移除它的私有约束。原本已私有的子目录仍能保护其后代。 */
async function exposure(dir: string, root: string, entries: Dirent[]) {
  const page = entries.find(entry => entry.parentPath === dir && isPage(entry));
  if (!page) return;
  const current = await permissions(full(page));
  if (!current) return "请先核对目录页的私有标记";
  if (!current.blocks || await inherited(path.dirname(dir), root)) return;
  const first = await firstPublic(entries, page);
  if (first) return "上移后将新增公开内容，请先处理私有标记：" + path.relative(dir, first);
}

async function keepProblem(dir: string, root: string, entries: Dirent[], children: Dirent[]) {
  if (!children.length) return;
  const parent = path.dirname(dir);
  if (parent === root && children.some(entry => entry.isFile() && isMarkdownPath(entry.name))) {
    return "根层不能放文章，请先移走直属文章";
  }
  const occupied = new Set((await fs.readdir(parent)).map(folded));
  const duplicate = children.find(entry => occupied.has(folded(entry.name)));
  if (duplicate) return "上级已有同名文件或目录：" + duplicate.name;
  return exposure(dir, root, entries);
}

/** 包含被折叠的子树、附件和目录页，确认后即使数量没变也不能误删改动。 */
async function version(dir: string, entries: Dirent[]) {
  const files = [];
  for (const entry of entries) {
    const file = full(entry);
    const digest = entry.isFile() ? sha256Hex(await fs.readFile(file)) : null;
    files.push(JSON.stringify([path.relative(dir, file), digest]));
  }
  return sha256Hex(JSON.stringify([dir, files.sort()]));
}

async function inspect(context: VaultContext, name: string) {
  const { dir, relative } = await requireSection(context, name);
  const root = await fs.realpath(docsRoot(context.vaultRoot));
  if (path.relative(root, dir).split(path.sep).join("/") !== relative) invalid("请从真实目录操作，不使用链接");
  const entries = await checkedEntries(dir);
  const children = entries.filter(entry => entry.parentPath === dir && !isPage(entry));
  const { articles, sections } = countEntries(dir, entries);
  const impact: FolderImpact = {
    resources: articles, folders: sections, items: [], hasContent: children.length > 0,
    version: await version(dir, entries), keepProblem: await keepProblem(dir, root, entries, children),
  };
  const folder = relative.split("/").slice(0, -1).join("/");
  return { impact, folder, dir, children, page: entries.filter(entry => entry.parentPath === dir && isPage(entry)) };
}

export async function sectionImpact(context: VaultContext, name: string): Promise<FolderImpact> {
  return (await inspect(context, name)).impact;
}

async function transfer(context: VaultContext, entry: Dirent, from: string, to: string) {
  const target = path.join(to, entry.name);
  if (await exists(target)) conflict("目标已存在：" + entry.name);
  const move = entry.isDirectory() ? moveFolder : moveFile;
  await move(context, path.join(from, entry.name), target);
}

async function restore(context: VaultContext, dir: string, moved: Dirent[]) {
  const pending: string[] = [];
  for (const entry of moved.reverse()) {
    try {
      await transfer(context, entry, path.dirname(dir), dir);
    } catch {
      pending.push(entry.name);
    }
  }
  if (pending.length) conflict("请核对未能移回、仍在上级目录的内容：" + pending.join("、"));
}

async function promote(context: VaultContext, name: string, plan: Awaited<ReturnType<typeof inspect>>) {
  const { dir, children, page } = plan;
  const parent = path.dirname(dir);
  const moved: Dirent[] = [];
  const expected = await version(dir, page);
  try {
    for (const entry of children) {
      await transfer(context, entry, dir, parent);
      moved.push(entry);
    }
    if (await version(dir, await checkedEntries(dir)) !== expected) conflict("目录已有其他改动，请重新检查");
    await trashSection(context, name);
  } catch (error) {
    await restore(context, dir, moved);
    throw error;
  }
}

export async function removeSection(context: VaultContext, input: CommandArgs<"section.remove">) {
  const plan = await inspect(context, input.path);
  if (plan.impact.version !== input.version) conflict("目录内容已变化，请重新确认");
  if (input.action === "keep") {
    if (plan.impact.keepProblem) conflict(plan.impact.keepProblem);
    await promote(context, input.path, plan);
  } else {
    await trashSection(context, input.path);
  }
  return { folder: plan.folder };
}
