import { promises as fs } from "node:fs";
import path from "node:path";
import { AppError } from "../contract/errors.ts";
import { docsRoot, exists, type VaultContext, writeVaultFile } from "./docs.ts";
import { editFrontMatterInner, joinFile, splitFile } from "./frontMatterEdit.ts";
import { isInsideRoot, normalizeRelPath } from "./paths.ts";
import { sectionIndexContent } from "./sections.ts";

/** 收集箱的目录页：标题「收集箱」，私有（C-5） */
export function inboxIndexContent(): string {
  const split = splitFile(sectionIndexContent("收集箱"));
  return joinFile({ ...split, inner: editFrontMatterInner(split.inner ?? "", { draft: true }, split.eol) });
}

/**
 * 收集箱目录（C-5）：设置里的目录（相对 docs/，默认「收集箱」）；第一次用到时不存在就建好，
 * 目录页的标题为「收集箱」，并设为私有。设的是好几级（「笔记/收集箱」）时一级一级建：每一级的真实位置都要在 docs/ 里
 * （指到外面的链接不会让外面多出目录，通用规则 4），新建的每一级都带目录页（X-2）。返回它相对 docs/ 的路径。
 */
export async function ensureInbox(context: VaultContext): Promise<string> {
  let relative: string;
  try {
    relative = normalizeRelPath(context.settings.inboxDir.trim() || "收集箱");
  } catch {
    throw new AppError("bad_request", `收集箱的目录不合规：${context.settings.inboxDir}`, { setting: "inboxDir" });
  }
  const docsReal = await fs.realpath(docsRoot(context.vaultRoot));
  const segments = relative.split("/");
  let current = docsReal;
  for (const [index, segment] of segments.entries()) {
    const next = path.join(current, segment);
    const created = !(await exists(next));
    if (created) {
      await fs.mkdir(next);
    }
    const real = await fs.realpath(next);
    if (!isInsideRoot(docsReal, real)) {
      throw new AppError("bad_request", `收集箱的目录不在 docs 目录里：${context.settings.inboxDir}`, { setting: "inboxDir" });
    }
    if (created) {
      const isInbox = index === segments.length - 1;
      await writeVaultFile(context, path.join(real, "_index.md"), isInbox ? inboxIndexContent() : sectionIndexContent(segment));
    }
    current = real;
  }
  return relative;
}
