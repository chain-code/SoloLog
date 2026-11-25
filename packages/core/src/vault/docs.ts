import { isUtf8 } from "node:buffer";
import { promises as fs } from "node:fs";
import path from "node:path";
import { AppError } from "../contract/errors.ts";
import { articleFileName } from "../contract/names.ts";
import type { Settings } from "../contract/settings.ts";
import type { Doc, DocKind, DocPropsPatch } from "../contract/vault.ts";
import type { Platform } from "../platform.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { versionOf } from "../util/hash.ts";
import { KeyedLock, pathKey } from "../util/locks.ts";
import { stripMarkdownExtension } from "../util/text.ts";
import { imagesForMove } from "./docAssets.ts";
import { parseFrontMatterInner, readDocProps } from "./frontMatter.ts";
import {
  editFrontMatterInner,
  type FieldValue,
  joinFile,
  type SplitFile,
  splitFile,
  withEol,
  withNewFrontMatter,
} from "./frontMatterEdit.ts";
import { ensureDirInside, isInsideRoot, isMarkdownPath, normalizeRelPath, resolveExistingFile } from "./paths.ts";
import { formatDate, renderTemplate } from "./template.ts";
import type { VaultWatcher } from "./watcher.ts";

/** 首页（R-6）的标题 */
export const HOME_TITLE = "首页";

/** 写内容仓库要用的东西：仓库位置、设置（模板、图片策略）、监听（记下自己的写入）、平台能力（回收站） */
export interface VaultContext {
  vaultRoot: string;
  settings: Settings;
  watcher: VaultWatcher | null;
  platform: Platform;
}

/** 目录页的文件名。Windows、macOS 的文件系统不分大小写：_INDEX.md 打开的也是它，比较时不分大小写 */
const SECTION_FILE = "_index.md";

function isSectionFileName(name: string): boolean {
  return name.normalize("NFC").toLowerCase() === SECTION_FILE;
}

export function docsRoot(vaultRoot: string): string {
  return path.join(vaultRoot, "docs");
}

/**
 * 同一个文件的「读、核对版本号、写」排队进行（docs/architecture.md 3.3 节）：
 * 保存正文和改属性同时来时，后到的那个会看到新的版本号（报 conflict），不会悄悄覆盖掉前一个。
 */
const fileLocks = new KeyedLock();

export function withFileLock<T>(file: string, task: () => Promise<T>): Promise<T> {
  return fileLocks.run(pathKey(file), task);
}

type FileHead = Omit<SplitFile, "body">;

/**
 * 每个文件最近一次读到、写下的 front matter。文件在外面被删了、移走了以后保存（K-3），
 * 按它重新创建：标题、私有、标签都不丢（不然私有文章会变成公开的）。
 */
const lastHeads = new Map<string, FileHead>();

function rememberHead(file: string, split: SplitFile): void {
  if (split.inner === null) {
    lastHeads.delete(pathKey(file));
    return;
  }
  lastHeads.set(pathKey(file), { bom: split.bom, open: split.open, inner: split.inner, close: split.close, eol: split.eol });
}

function moveHead(from: string, to: string): void {
  const head = lastHeads.get(pathKey(from));
  lastHeads.delete(pathKey(from));
  if (head) {
    lastHeads.set(pathKey(to), head);
  }
}

interface DocLocation {
  file: string;
  relative: string;
  kind: DocKind;
}

function kindOf(relative: string): DocKind {
  if (!relative) {
    return "home";
  }
  return isSectionFileName(path.posix.basename(relative)) ? "section" : "article";
}

/**
 * 已经存在的文件（M5 核查）：种类按真实的文件名判断——给的路径写成 _INDEX.md、短文件名、链接，
 * 打开的仍是目录页，不能当文章改。给的路径和真实位置只差大小写时，换成真实的写法（交出去的路径和目录树、索引里的一致）；
 * 经链接指到别处的保留原来的路径。
 */
async function locateExisting(vaultRoot: string, relative: string): Promise<DocLocation> {
  const root = docsRoot(vaultRoot);
  const file = await resolveExistingFile(root, relative);
  const realRelative = path.relative(await fs.realpath(root), file).split(path.sep).join("/");
  const sameIgnoringCase = realRelative.normalize("NFC").toLowerCase() === relative.normalize("NFC").toLowerCase();
  const shown = sameIgnoringCase ? realRelative : relative;
  const kind = isSectionFileName(path.basename(file)) || kindOf(shown) === "section" ? "section" : "article";
  return { file, relative: shown, kind };
}

/** 首页：仓库根目录的 _index.md；它是链接时，真实位置也得在仓库里 */
async function locateHome(vaultRoot: string, mustExist: boolean): Promise<DocLocation> {
  const file = path.join(vaultRoot, "_index.md");
  const real = await fs.realpath(file).catch(() => null);
  if (real === null) {
    if (mustExist) {
      throw new AppError("not_found", "找不到首页文件 _index.md");
    }
    return { file, relative: "", kind: "home" };
  }
  if (!isInsideRoot(await fs.realpath(vaultRoot), real)) {
    throw new AppError("bad_request", "首页文件是指向仓库外面的链接，不能读写");
  }
  return { file: real, relative: "", kind: "home" };
}

/** 文章路径 → 文件；空串是首页（仓库根目录的 _index.md）。mustExist 为假时允许文件还不存在（K-3 保存会重新创建） */
async function locateDoc(vaultRoot: string, docPath: string, mustExist = true): Promise<DocLocation> {
  if (docPath.trim() === "") {
    return locateHome(vaultRoot, mustExist);
  }
  const relative = normalizeRelPath(docPath);
  if (!isMarkdownPath(relative)) {
    throw new AppError("bad_request", `只能打开 Markdown 文件：${relative}`);
  }
  if (mustExist) {
    return locateExisting(vaultRoot, relative);
  }
  const file = path.resolve(docsRoot(vaultRoot), ...relative.split("/"));
  try {
    return await locateExisting(vaultRoot, relative);
  } catch (error) {
    if (error instanceof AppError && error.code === "not_found") {
      // 文件不在了：它的目录得还在、还在 docs/ 里
      const parent = await fs.realpath(path.dirname(file)).catch(() => null);
      const realDocs = await fs.realpath(docsRoot(vaultRoot));
      if (parent && isInsideRoot(realDocs, parent)) {
        return { file: path.join(parent, path.basename(file)), relative, kind: kindOf(relative) };
      }
    }
    throw error;
  }
}

function titleFor(kind: DocKind, relative: string, props: { title?: string }): string {
  if (kind === "home") {
    return HOME_TITLE;
  }
  if (kind === "section") {
    const folder = path.posix.dirname(relative);
    return props.title ?? (folder === "." ? "docs" : path.posix.basename(folder));
  }
  return props.title ?? stripMarkdownExtension(path.posix.basename(relative));
}

/**
 * 写之前确认位置（通用规则 4、K-4）：目标所在目录的真实位置在 root 里；
 * 目标本身是符号链接时，它指向的地方也得在 root 里（原子写会顺着链接写到它指向的文件）。
 */
async function assertWritable(file: string, root: string): Promise<void> {
  const realRoot = await fs.realpath(root);
  const parent = await fs.realpath(path.dirname(file)).catch(() => null);
  if (parent === null || !isInsideRoot(realRoot, parent)) {
    throw new AppError("bad_request", "要写的文件不在内容仓库里");
  }
  const info = await fs.lstat(file).catch(() => null);
  if (info?.isSymbolicLink()) {
    const real = await fs.realpath(file).catch(() => null);
    if (real === null || !isInsideRoot(realRoot, real)) {
      throw new AppError("bad_request", "这个文件是指向仓库外面的链接，不能写");
    }
  }
}

/**
 * 写仓库里的文件：先确认位置，原子写，并告诉监听这是自己写的（docs/architecture.md 3.3、3.5 节）。
 * root 是允许写的范围：默认 docs/，首页是仓库根目录。返回新版本号。
 */
export async function writeVaultFile(context: VaultContext, file: string, content: string, root = docsRoot(context.vaultRoot)): Promise<string> {
  await assertWritable(file, root);
  const bytes = Buffer.from(content, "utf8");
  context.watcher?.noteWrite(file, bytes);
  try {
    await writeFileAtomic(file, bytes);
  } catch (error) {
    context.watcher?.forget(file);
    throw error;
  }
  return versionOf(bytes);
}

/** 应用只按 UTF-8 读写；别的编码（UTF-16、GBK）的文件改了会被写坏，所以不改 */
function requireUtf8(bytes: Buffer): void {
  if (!isUtf8(bytes)) {
    throw new AppError("bad_request", "这个文件不是 UTF-8 编码，应用里不能改，免得写坏；可以先用别的编辑器转成 UTF-8");
  }
}

/**
 * 读一篇文章、首页或目录页（R-1、R-6、R-7、E-2）。
 * 正文统一用 \n 换行交给界面；保存时再换回文件原来的换行符（E-3）。
 */
export async function readDoc(vaultRoot: string, docPath: string): Promise<Doc> {
  const location = await locateDoc(vaultRoot, docPath);
  const bytes = await fs.readFile(location.file);
  const split = splitFile(bytes.toString("utf8"));
  rememberHead(location.file, split);
  const frontMatter = parseFrontMatterInner(split.inner ?? "");
  const props = readDocProps(frontMatter.fields);
  const doc: Doc = {
    path: location.relative,
    kind: location.kind,
    special: location.kind === "section" && frontMatter.fields.special === true,
    title: titleFor(location.kind, location.relative, props),
    props,
    body: withEol(split.body, "\n"),
    version: versionOf(bytes),
  };
  if (frontMatter.error) {
    doc.frontMatterError = frontMatter.error;
  }
  return doc;
}

async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(file);
  } catch (error) {
    if (isErrno(error, "ENOENT")) {
      return null;
    }
    throw error;
  }
}

function conflict(current: Buffer): AppError {
  return new AppError("conflict", "这篇文章在外部被改过", { version: versionOf(current) });
}

/**
 * 保存正文（E-3、E-12，docs/architecture.md 3.3 节）：版本号对不上就报 conflict（附现在的版本号）；
 * 用文件现在的 front matter 拼上新正文，换行符沿用原文件的；没有 front matter 时按模板补上（首页不补，首页没有属性）。
 * 文件已经不在了（K-3）就重新创建它，front matter 用最近一次读到的。返回新版本号，以及是不是重新创建的。
 */
export async function saveDoc(
  context: VaultContext,
  docPath: string,
  body: string,
  version: string,
): Promise<{ version: string; recreated: boolean }> {
  const location = await locateDoc(context.vaultRoot, docPath, false);
  return withFileLock(location.file, async () => {
    const current = await readIfExists(location.file);
    if (current && versionOf(current) !== version) {
      throw conflict(current);
    }
    let file: SplitFile;
    if (current) {
      requireUtf8(current);
      file = splitFile(current.toString("utf8"));
    } else {
      const head = lastHeads.get(pathKey(location.file));
      file = head ? { ...head, body: "" } : splitFile("");
    }
    if (file.inner === null && location.kind !== "home") {
      const title = titleFor(location.kind, location.relative, {});
      file = withNewFrontMatter(file, renderTemplate(context.settings.articleTemplate, title));
    }
    const next = { ...file, body: withEol(body, file.eol) };
    const root = location.kind === "home" ? context.vaultRoot : docsRoot(context.vaultRoot);
    const saved = await writeVaultFile(context, location.file, joinFile(next), root);
    rememberHead(location.file, next);
    return { version: saved, recreated: current === null };
  });
}

/** 属性的改动 → front matter 的字段（E-7～E-9）；null 表示删掉 */
export function propsToFields(patch: DocPropsPatch): Record<string, FieldValue> {
  const fields: Record<string, FieldValue> = {};
  if (patch.title !== undefined) fields.title = patch.title ?? undefined;
  if (patch.weight !== undefined) fields.weight = patch.weight ?? undefined;
  if (patch.date !== undefined) fields.date = patch.date ?? undefined;
  if (patch.description !== undefined) fields.description = patch.description || undefined;
  if (patch.private !== undefined) fields.draft = patch.private ? true : undefined;
  // 同一个标签写两次没有意义（M5 核查：外部工具传了重复的）
  if (patch.tags !== undefined) fields.tags = [...new Set(patch.tags)];
  if (patch.flat !== undefined) fields.bookFlatSection = patch.flat ? true : undefined;
  if (patch.collapse !== undefined) fields.bookCollapseSection = patch.collapse ? true : undefined;
  return fields;
}

/**
 * 改文件 front matter 里的几个字段（E-7、L-12）：只动这几个字段，其余字段、注释、正文不动；
 * 没有 front matter 时按模板补上（E-3）。给了 version 就核对，文件不在了报 not_found；
 * 没给 version 时文件不存在就新建（目录页）。返回新版本号。
 */
export async function editFields(
  context: VaultContext,
  file: string,
  fields: Record<string, FieldValue>,
  options: { version?: string; title: string },
): Promise<string> {
  return withFileLock(file, async () => {
    const current = await readIfExists(file);
    if (options.version !== undefined) {
      if (!current) {
        throw new AppError("not_found", "这篇文章的文件已经不在了");
      }
      if (versionOf(current) !== options.version) {
        throw conflict(current);
      }
    }
    if (current) {
      requireUtf8(current);
    }
    let split = splitFile(current ? current.toString("utf8") : "");
    if (split.inner === null) {
      split = withNewFrontMatter(split, renderTemplate(context.settings.articleTemplate, options.title));
    }
    const next = { ...split, inner: editFrontMatterInner(split.inner ?? "", fields, split.eol) };
    const saved = await writeVaultFile(context, file, joinFile(next));
    rememberHead(file, next);
    return saved;
  });
}

/**
 * 一次改正文和属性（外部工具的 update_note，M-3）：读一次、核对一次版本号，在内存里把新 front matter 和新正文都算好，
 * 一次原子写。改属性做不了（比如 front matter 写成一行的 {…}）时在写之前就报错，正文也不动——
 * 不会出现「正文写进去了、属性没写上，却只回一个失败」。首页没有属性。返回新版本号。
 */
export async function updateDoc(
  context: VaultContext,
  docPath: string,
  change: { body?: string; patch?: DocPropsPatch },
  version: string,
): Promise<{ version: string }> {
  const location = await locateDoc(context.vaultRoot, docPath);
  if (location.kind === "home" && change.patch) {
    throw new AppError("bad_request", "首页没有属性");
  }
  return withFileLock(location.file, async () => {
    const current = await readIfExists(location.file);
    if (!current) {
      throw new AppError("not_found", "这篇文章的文件已经不在了");
    }
    if (versionOf(current) !== version) {
      throw conflict(current);
    }
    requireUtf8(current);
    let next = splitFile(current.toString("utf8"));
    if (next.inner === null && location.kind !== "home") {
      next = withNewFrontMatter(next, renderTemplate(context.settings.articleTemplate, titleFor(location.kind, location.relative, {})));
    }
    if (change.patch) {
      next = { ...next, inner: editFrontMatterInner(next.inner ?? "", propsToFields(change.patch), next.eol) };
    }
    if (change.body !== undefined) {
      next = { ...next, body: withEol(change.body, next.eol) };
    }
    const root = location.kind === "home" ? context.vaultRoot : docsRoot(context.vaultRoot);
    const saved = await writeVaultFile(context, location.file, joinFile(next), root);
    rememberHead(location.file, next);
    return { version: saved };
  });
}

/** 改文章属性（E-7～E-9）；首页没有属性面板（E-12） */
export async function setDocProps(
  context: VaultContext,
  docPath: string,
  patch: DocPropsPatch,
  version: string,
): Promise<{ version: string }> {
  const location = await locateDoc(context.vaultRoot, docPath);
  if (location.kind === "home") {
    throw new AppError("bad_request", "首页没有属性");
  }
  const title = titleFor(location.kind, location.relative, {});
  return { version: await editFields(context, location.file, propsToFields(patch), { version, title }) };
}

/**
 * 目录路径（相对 docs/，"" 是 docs/ 本身）→ 真实的目录；不存在或不在 docs/ 里时报错。
 * 不是 "" 的路径，真实位置却就是 docs/ 本身（指回 docs 的链接）时也拒绝：免得把整个 docs 当成一个子目录去删、去移。
 */
export async function resolveSectionDir(vaultRoot: string, sectionPath: string): Promise<{ dir: string; relative: string }> {
  const relative = normalizeRelPath(sectionPath, { allowEmpty: true });
  const root = await fs.realpath(docsRoot(vaultRoot));
  const dir = relative ? path.resolve(root, ...relative.split("/")) : root;
  let real: string;
  try {
    real = await fs.realpath(dir);
  } catch {
    throw new AppError("not_found", `找不到目录：${relative || "docs"}`);
  }
  if (!isInsideRoot(root, real) || !(await fs.stat(real)).isDirectory()) {
    throw new AppError("bad_request", `不是 docs 里的目录：${relative}`);
  }
  if (relative && path.relative(root, real) === "") {
    throw new AppError("bad_request", `这个目录其实就是 docs 本身：${relative}`);
  }
  return { dir: real, relative };
}

export async function exists(file: string): Promise<boolean> {
  return fs
    .lstat(file)
    .then(() => true)
    .catch(() => false);
}

/**
 * 文章的文件名（L-7、L-8）：按通用规则 5 整理。_index 是目录页的名字；index 会让 Hugo 把整个目录当成一篇文章（leaf bundle），
 * 同目录的别的文章不再是页面。这两个文章都不能用。
 */
function articleName(name: string): string {
  const fileName = articleFileName(name);
  if (!fileName) {
    throw new AppError("bad_request", "文件名无效：整理后是空的（名字里只有空白、点或者 \\ / : * ? \" < > | 这类字符）");
  }
  if (isSectionFileName(fileName)) {
    throw new AppError("bad_request", "_index 是目录页的文件名，文章不能用");
  }
  if (fileName.toLowerCase() === "index.md") {
    throw new AppError("bad_request", "index 不能当文章名：Hugo 会把整个目录当成一篇文章，同目录的别的文章就不再是页面了");
  }
  return fileName;
}

/** 新建文章时一起写进去的内容（外部工具的 create_note 一次写好，M-3） */
export interface NewDocContent {
  /** 标题原样写进 front matter；不给就是模板里的（整理后的文件名） */
  title?: string;
  body?: string;
  tags?: string[];
  /** true：私有（draft: true）；false：公开（模板里有 draft 也去掉）；不给：按模板 */
  private?: boolean;
  /** 写进 date（AI 存为文章，A-6）；不给就是模板里的 */
  date?: Date;
}

/**
 * 新建文章（L-7）：文件名按通用规则 5 整理，内容是文章模板，标题默认是整理后的文件名。
 * 要一起写的标题、标签、私有、正文在内存里拼好再一次写入（改 front matter 做不了时什么都不写）。
 * 根层（docs/ 本身）不能新建；同名文件已存在时报 conflict（details.path 是已有的那篇）。返回新文章的路径和版本号。
 */
export async function createDoc(
  context: VaultContext,
  sectionPath: string,
  name: string,
  content: NewDocContent = {},
): Promise<{ path: string; version: string }> {
  const fileName = articleName(name);
  const { dir, relative } = await resolveSectionDir(context.vaultRoot, sectionPath);
  if (!relative) {
    throw new AppError("bad_request", "文章要建在某个目录里，不能建在根层");
  }
  const file = path.join(dir, fileName);
  const docPath = path.posix.join(relative, fileName);
  return withFileLock(file, async () => {
    if (await exists(file)) {
      throw new AppError("conflict", "同一目录下已有同名的文章", { path: docPath });
    }
    // 模板里填标题（renderTemplate 按 {{title}} 在不在引号里决定怎么写，标题里有「: 」「[」也不会写坏 YAML，M5 复核）；
    // 给了标题的再按字段写一次，模板里没有 {{title}} 时也有标题
    let split = splitFile(`${renderTemplate(context.settings.articleTemplate, content.title ?? stripMarkdownExtension(fileName))}\n`);
    const fields: Record<string, FieldValue> = {};
    if (content.title !== undefined) fields.title = content.title;
    if (content.date !== undefined) fields.date = formatDate(content.date);
    if (content.tags !== undefined && content.tags.length > 0) fields.tags = [...new Set(content.tags)];
    if (content.private !== undefined) fields.draft = content.private ? true : undefined;
    if (Object.keys(fields).length > 0) {
      if (split.inner === null) {
        // 模板里没有 front matter：补一段空的再写字段，不然字段会落在 --- 外面
        split = { ...split, open: `---${split.eol}`, inner: "", close: `---${split.eol}` };
      }
      try {
        split = { ...split, inner: editFrontMatterInner(split.inner ?? "", fields, split.eol) };
      } catch (error) {
        // 新文章还没写进去：问题出在设置里的文章模板（M5 复核：原来的提示让人去修一个并不存在的文件）
        if (error instanceof AppError && error.details?.frontMatter) {
          throw new AppError("bad_request", `设置里的文章模板的 front matter 有问题（${error.message}），在设置的「写作」页检查文章模板`, {
            setting: "articleTemplate",
          });
        }
        throw error;
      }
    }
    if (content.body !== undefined) {
      split = { ...split, body: withEol(content.body, split.eol) };
    }
    const version = await writeVaultFile(context, file, joinFile(split));
    rememberHead(file, split);
    return { path: docPath, version };
  });
}

/** 挪一个文件：记下新旧位置（监听当成自己的改动）；失败时收回记号 */
async function moveFile(context: VaultContext, from: string, to: string): Promise<void> {
  const bytes = await fs.readFile(from);
  context.watcher?.noteRemoval(from);
  context.watcher?.noteWrite(to, bytes);
  try {
    await fs.rename(from, to);
  } catch (error) {
    context.watcher?.forget(from);
    context.watcher?.forget(to);
    throw error;
  }
  moveHead(from, to);
}

/** 复制一个文件（移动文章时共用的图片，L-9）：目标已经有了不覆盖；写成功了再告诉监听 */
async function copyFile(context: VaultContext, from: string, to: string): Promise<void> {
  const bytes = await fs.readFile(from);
  await fs.writeFile(to, bytes, { flag: "wx" });
  context.watcher?.noteWrite(to, bytes);
}

/**
 * 只改大小写的重命名（Windows、macOS 上不分大小写）时，新名字「已存在」的就是它自己。
 * 只在两个路径只差大小写时才算；比较文件 ID 用 bigint，普通的数字放不下 NTFS 的 64 位 ID，会把不同的文件当成同一个。
 */
export async function sameFile(left: string, right: string): Promise<boolean> {
  if (left.toLowerCase() !== right.toLowerCase()) {
    return false;
  }
  const [a, b] = await Promise.all([
    fs.stat(left, { bigint: true }).catch(() => null),
    fs.stat(right, { bigint: true }).catch(() => null),
  ]);
  return a !== null && b !== null && a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
}

/** 重命名文章（L-8）：改的是文件名；同目录已有同名文件时报 conflict。返回新路径 */
export async function renameDoc(context: VaultContext, docPath: string, name: string): Promise<{ path: string }> {
  const location = await locateDoc(context.vaultRoot, docPath);
  if (location.kind !== "article") {
    throw new AppError("bad_request", "首页、目录页不能重命名");
  }
  const fileName = articleName(name);
  const target = path.join(path.dirname(location.file), fileName);
  if (target === location.file) {
    return { path: location.relative };
  }
  await withFileLock(location.file, async () => {
    if ((await exists(target)) && !(await sameFile(location.file, target))) {
      throw new AppError("conflict", "同一目录下已有同名文章");
    }
    await moveFile(context, location.file, target);
  });
  return { path: path.posix.join(path.posix.dirname(location.relative), fileName).replace(/^\.\//, "") };
}

/**
 * 移动文章（L-9）：移到原来的目录不做事；目标目录已有同名文件时报 conflict。
 * 文章的图片（正文引用的、在文章目录里的）跟过去，相对路径不变，图片照常显示：只有它用的搬过去，别的文章也在用的
 * 复制一份过去（原来的留着）。
 * - 动手之前先核对：目标处已有同名的图片时，内容一样就不用过去（那里已经是这张图），不一样就报 conflict、什么都不动；
 * - 两头的真实位置都要在 docs/ 里（图片目录可能是指到别处的链接，通用规则 4），不在的那张不动。源头在文章挪动之前查，
 *   目标在挪完以后一级一级建目录时查（查不过就留在原处，和 L-9 一样）。
 * 返回新路径。
 */
export async function moveDoc(context: VaultContext, docPath: string, sectionPath: string): Promise<{ path: string }> {
  const location = await locateDoc(context.vaultRoot, docPath);
  if (location.kind !== "article") {
    throw new AppError("bad_request", "只能移动文章");
  }
  const { dir, relative } = await resolveSectionDir(context.vaultRoot, sectionPath);
  if (!relative) {
    throw new AppError("bad_request", "文章要放在某个目录里，不能放在根层");
  }
  const name = path.basename(location.file);
  const target = path.join(dir, name);
  const fromDir = path.dirname(location.file);
  if (pathKey(fromDir) === pathKey(dir)) {
    return { path: location.relative };
  }
  await withFileLock(location.file, async () => {
    if (await exists(target)) {
      throw new AppError("conflict", "目标目录已有同名文章");
    }
    const body = splitFile(await fs.readFile(location.file, "utf8")).body;
    const docsReal = await fs.realpath(docsRoot(context.vaultRoot));
    const plan: Array<{ image: string; copy: boolean }> = [];
    const images = await imagesForMove(context.vaultRoot, location.file, body);
    const candidates = [...images.move.map((image) => ({ image, copy: false })), ...images.copy.map((image) => ({ image, copy: true }))];
    for (const { image, copy } of candidates) {
      const from = path.join(fromDir, ...image.split("/"));
      if (!isInsideRoot(docsReal, await fs.realpath(path.dirname(from)))) {
        continue;
      }
      const existing = await fs.readFile(path.join(dir, ...image.split("/"))).catch(() => null);
      if (existing) {
        if (existing.equals(await fs.readFile(from))) {
          continue;
        }
        throw new AppError("conflict", `目标目录已有同名的图片 ${image}，内容不一样，移过去后这篇文章会显示那张图。先给其中一张改名再移动`);
      }
      plan.push({ image, copy });
    }
    await moveFile(context, location.file, target);
    for (const { image, copy } of plan) {
      const segments = image.split("/");
      const fileName = segments.pop() ?? "";
      const folder = await ensureDirInside(docsReal, dir, segments, "图片的目标位置不在 docs 目录里").catch(() => null);
      if (folder) {
        const from = path.join(fromDir, ...image.split("/"));
        const to = path.join(folder, fileName);
        await (copy ? copyFile(context, from, to) : moveFile(context, from, to)).catch(() => undefined);
      }
    }
  });
  return { path: path.posix.join(relative, name) };
}

/** 删除文章（L-10）：移到系统回收站 */
export async function trashDoc(context: VaultContext, docPath: string): Promise<void> {
  const location = await locateDoc(context.vaultRoot, docPath);
  if (location.kind !== "article") {
    throw new AppError("bad_request", "首页、目录页不能单独删除");
  }
  const trash = context.platform.trash;
  if (!trash) {
    throw new AppError("bad_request", "这里不能删除文件");
  }
  await withFileLock(location.file, async () => {
    context.watcher?.noteRemoval(location.file);
    try {
      await trash(location.file);
    } catch (error) {
      context.watcher?.forget(location.file);
      throw error;
    }
  });
}

/** 文章的绝对路径（Typora 打开、图片插入用） */
export async function docFile(vaultRoot: string, docPath: string): Promise<{ file: string; kind: DocKind; relative: string }> {
  return locateDoc(vaultRoot, docPath);
}
