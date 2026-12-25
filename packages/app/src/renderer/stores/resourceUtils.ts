import {
  type DraftInput,
  type LibraryKey,
  type ResourceSummary,
  type ResourceType,
  type SkillFile,
  type WorkflowFields,
  nativeFiles,
} from "@sololog/core/contract";

export const resourceLabels = { article: "文章", tool: "工具", skill: "Skill", agent: "Agent", workflow: "工作流", bookmark: "开源收藏" };
export const permissionLabels = { read: "读取", write: "写入", network: "网络", execute: "执行" };
export const libraryKey = (type: ResourceType) => ({
  article: "docs", bookmark: "bookmarks", tool: "tools", skill: "skills", agent: "agents", workflow: "workflows",
} as const)[type];
export const resourceType = (key: LibraryKey) => ({
  docs: "article", bookmarks: "bookmark", tools: "tool", skills: "skill", agents: "agent", workflows: "workflow",
} as const)[key];

export { resourceKey, reference as resourceRef } from "@sololog/core/contract";

export function resourceLabel(item: ResourceSummary): string {
  return [resourceLabels[item.type], item.folder, item.title].filter(Boolean).join(" / ");
}

export function inFolder(folder: string, branch: string): boolean {
  return !branch || folder === branch || folder.startsWith(branch + "/");
}

/** 定义文件由表单生成，用户只可替换配套附件。 */
export function editableFiles(type: DraftInput["type"], files: SkillFile[]): SkillFile[] {
  return files.filter(file => !nativeFiles[type].includes(file.path));
}

export function stepInput(flow: WorkflowFields, index: number): string {
  return index === 0 ? flow.input : flow.steps[index - 1]!.output;
}

export function moveStep(flow: WorkflowFields, index: number, delta: 1 | -1): void {
  const target = index + delta;
  if (!flow.steps[target]) return;
  const [moved] = flow.steps.splice(index, 1);
  flow.steps.splice(target, 0, moved!);
}

export function typeFields(type: DraftInput["type"]): Partial<DraftInput> {
  switch (type) {
    case "tool": return { tool: { kind: "url", purpose: "", url: "", platform: "", version: "", usage: "", output: "" } };
    case "agent": return { agent: { role: "", instructions: "", permissions: [], dependencies: [], example: "" } };
    case "workflow": return { workflow: { goal: "", input: "", steps: [{ executor: null, action: "", output: "" }] } };
    default: return {};
  }
}
