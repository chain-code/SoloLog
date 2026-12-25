import { validWebAddress, type AgentFields, type Bookmark, type ResourceRef, type ToolFields, type WorkflowFields } from "../contract/resources.ts";
import { resourceCard } from "../contract/resourceFields.ts";
import { nativeFiles } from "../contract/workspace.ts";
import { pageWriter, type PageLinks, writeGrouped } from "./routes.ts";
import { reviewedFiles, type SkillCandidate } from "./skills.ts";

/** 类别字段与逐项审阅取交集。程序参数、权限、文件原件、私人备注没有站点字段。 */
export const PUBLIC_FIELDS = {
  bookmarks: ["description", "url", "stars", "forks", "language", "license", "pushedAt", "fetchedAt"],
  tools: ["purpose", "url", "platform", "version", "usage", "output", "sourceUrl"],
  agents: ["role", "dependencies", "example"],
  workflows: ["goal", "input", "steps"],
} as const;

type Reviewed = Pick<SkillCandidate, "route" | "folders" | "state" | "private" | "inherited" | "files"> & {
  id: string;
  added?: number;
  approved: readonly string[];
};
type Tool = { type: "tool"; title: string; fields: ToolFields };
type Agent = { type: "agent"; title: string; fields: Pick<AgentFields, "role" | "example"> & { capabilities: readonly string[] } };
type Workflow = { type: "workflow"; title: string; fields: WorkflowFields };
type Card = { type: "bookmark"; fields: Omit<Bookmark, "repoId" | "note"> };
export type ResourceCandidate = Reviewed & (Tool | Agent | Workflow | Card);

function externalUrl(value: string) {
  if (!validWebAddress(value)) throw new Error("请核对无凭据的公开网址");
  return value;
}

function bookmarkFields({ fields, approved }: Reviewed & Card) {
  const { name, url } = fields;
  if (fields.kind === "link") externalUrl(url);
  else if (!/^[\w.-]+\/[\w.-]+$/.test(name) || url !== "https://github.com/" + name) throw new Error("请核对原仓库链接");
  const keys = fields.kind === "link" ? ["description","url"] as const : PUBLIC_FIELDS.bookmarks;
  return Object.fromEntries(keys.map(key => {
    if (!approved.includes(key)) throw new Error(`请核对收藏快照：${key}`);
    return [key, fields[key]];
  }));
}

export function publicTitle(item: ResourceCandidate) {
  const title = item.type === "bookmark" ? item.fields.title ?? item.fields.name : item.title;
  if (!title.trim()) throw new Error("请核对公开名称");
  return title;
}

function snapshot(item: Reviewed & Card) {
  const title = publicTitle(item);
  const fields = bookmarkFields(item);
  const repository = item.fields.kind !== "link";
  const {url, stars, fetchedAt} = item.fields;
  const card = resourceCard({type:item.type, title, url, repository, stars:fetchedAt ? stars : undefined});
  return {title, fields, card, repository};
}

const toolText = PUBLIC_FIELDS.tools.filter(key => key !== "url" && key !== "sourceUrl");

function toolFields(entry: Reviewed & Tool) {
  const { fields, approved } = entry;
  const values: Partial<ToolFields> = {};
  for (const key of toolText) {
    if (approved.includes(key) && fields[key].trim()) values[key] = fields[key];
  }
  if (!values.purpose) throw new Error("请核对工具用途");
  if (fields.kind === "url") {
    if (!approved.includes("url")) throw new Error("请核对网址");
    values.url = externalUrl(fields.url);
    if (approved.includes("sourceUrl") && fields.sourceUrl) values.sourceUrl = externalUrl(fields.sourceUrl);
  }
  return values;
}

function agentFields({ fields, approved }: Reviewed & Agent) {
  if (!approved.includes("role") || !fields.role.trim()) throw new Error("请核对角色职责");
  return {
    role: fields.role,
    dependencies: approved.includes("dependencies") ? fields.capabilities : undefined,
    example: approved.includes("example") ? fields.example : undefined,
  };
}

type Performer = (flow: ResourceRef, executor: ResourceRef) => {title:string;route:string} | undefined;

function workflowFields(item: Reviewed & Workflow, performer: Performer) {
  const { fields, approved } = item;
  const { goal, input, steps } = fields;
  if (!PUBLIC_FIELDS.workflows.every(key => approved.includes(key)) || !goal.trim() || !steps.length) {
    throw new Error("请核对流程说明");
  }
  return { goal, input, steps: workflowSteps(item,performer) };
}

function workflowSteps(item: Reviewed & Workflow, performer: Performer) {
  const {input,steps}=item.fields;
  return steps.map(({ action, output, executor }, i) => {
    if (!action.trim() || !output.trim()) throw new Error(`请核对第 ${i + 1} 步`);
    const actor = executor && performer(item,executor);
    return { action, input: i ? steps[i - 1].output : input, output, manual: executor === null,
      performer:actor?.title, performerRoute:actor?.route };
  });
}

/** 只对同库已公开条目编号，既不暴露添加时间，也不留下不公开条目的序号空隙。 */
function cardOrder(entries: readonly ResourceCandidate[], type: "tool" | "bookmark") {
  const times = new Set(entries.filter(item=>item.type === type).flatMap(item=>item.added === undefined ? [] : [item.added]));
  const ranks = new Map([...times].sort((a,b)=>a-b).map((time,index)=>[time,index+1]));
  let order = 0;
  return ({added}: Reviewed) => ({order:order++, recent:added === undefined ? 0 : ranks.get(added)});
}

/** RES-01、04、05、07 只接收当批公开项。顺序是公开集合内的相对值。 */
export function resourceInputs(entries: readonly ResourceCandidate[], links: PageLinks, performer: Performer) {
  const files: Record<string, string> = {};
  const write = pageWriter(files);
  const bookmarks = cardOrder(entries,"bookmark");
  const tools = cardOrder(entries,"tool");
  for (const item of entries) {
    const extra = links.get(item.route);
    if (item.type === "bookmark") {
      writeGrouped(write, "bookmarks", item, { ...snapshot(item), ...bookmarks(item), ...extra });
      continue;
    }
    const listed = item.type === "tool" ? item.files.filter(file => !nativeFiles.tool.includes(file.displayName)) : item.files;
    const page = { title: publicTitle(item), files: reviewedFiles(listed), ...extra };
    if (item.type === "tool") {
      const fields = toolFields(item);
      const card = resourceCard({type:item.type, title:item.title, url:fields.url, platform:fields.platform});
      const tool = { ...page, fields, card, ...tools(item) };
      writeGrouped(write, "tools", item, tool);
    } else {
      const fields = item.type === "agent" ? agentFields(item) : workflowFields(item, performer);
      const resource = { ...page, fields };
      writeGrouped(write, `${item.type}s`, item, resource);
    }
  }
  return files;
}
