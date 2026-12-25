import { SKILL_FIELDS } from "../contract/skillFields.ts";
import type { SkillDetail, SkillFields } from "../contract/workspace.ts";
import { isPublic } from "../contract/visibility.ts";
import { type PageLinks, pageWriter, writeGrouped } from "./routes.ts";

/** RES-08 只接收已核对的展示字段、栏目路径及审阅选择。不接收 SKILL.md、文件路径或包正文。 */
export interface SkillCandidate extends Pick<SkillDetail, "title" | "skill" | "private" | "inherited"> {
  state: "archived" | "draft";
  route: string;
  folders: readonly string[];
  approved: readonly (keyof SkillFields)[];
  descriptionOnly?: boolean;
  files: readonly { displayName: string; purpose: string; approved: boolean }[];
}

function approvedFields(entry: SkillCandidate) {
  const fields: Partial<SkillFields> = {};
  for (const { key } of SKILL_FIELDS) {
    if (!entry.approved.includes(key)) continue;
    if (key === "steps") fields.steps = entry.skill.steps;
    else if (entry.skill[key].trim()) fields[key] = entry.skill[key];
  }
  return fields;
}

function pageOf(entry: SkillCandidate) {
  const fields = approvedFields(entry);
  if (!entry.title.trim() || !fields.scenario) throw new Error("请核对公开名称和适用场景");
  if (entry.descriptionOnly) return {title:entry.title,fields:{scenario:fields.scenario},files:reviewedFiles(entry.files)};
  if (!fields.steps?.length || fields.steps.some(step => !step.trim())) throw new Error("请核对公开的操作步骤");
  return { title: entry.title, fields, files: reviewedFiles(entry.files) };
}

export function reviewedFiles(files: SkillCandidate["files"]) {
  return files.filter(file => file.approved === true)
    .map(({ displayName, purpose }) => ({ displayName, purpose }));
}

/** PUB-01 仅为获准的正式技能创建父目录。撤回后重建时不会残留独占目录。 */
export function skillInputs(entries: readonly SkillCandidate[], links?: PageLinks): Record<string, string> {
  const files: Record<string, string> = {};
  const write = pageWriter(files);
  for (const entry of entries) {
    if (entry.state !== "archived" || !isPublic(entry)) continue;
    writeGrouped(write, "skills", entry, { ...pageOf(entry), ...links?.get(entry.route) });
  }
  return files;
}
