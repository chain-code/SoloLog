import { type InstallationSource, installedEntry } from "../library/installation.ts";
import { parse, stringify } from "yaml";
import type { AiTool } from "../contract/ai.ts";
import type { InstallProbe } from "../contract/install.ts";
import type { ResourceDetail } from "../contract/library.ts";
import type { AgentFields } from "../contract/resources.ts";

import { conflict } from "../contract/errors.ts";
import type { Part } from "./target.ts";

type Support = Awaited<ReturnType<InstallProbe>>;
const unknown: Support = {version:"",skill:false,readOnlyAgent:false};

export async function supportFor(probe: InstallProbe | undefined, client: AiTool) {
  if (!probe || client === "dsh") return unknown;
  const report = await probe(client).catch(() => unknown);
  return report.version.trim() ? report : unknown;
}

function roleFile(client: AiTool, name: string, agent: AgentFields): Part {
  const description = agent.role.trim();
  if (client === "claude") {
    const header = stringify({name,description,tools:"Read, Grep, Glob"},{defaultStringType:"QUOTE_DOUBLE",defaultKeyType:"PLAIN"});
    return { path:`.claude/agents/${name}.md`,bytes:Buffer.from(`---\n${header}---\n\n${agent.instructions}\n`) };
  }
  const config = { name, description, sandbox_mode:"read-only", developer_instructions:agent.instructions };
  const entries = Object.entries(config).map(([key,value]) => key+" = "+JSON.stringify(value));
  return {path:`.codex/agents/${name}.toml`,bytes:Buffer.from(entries.join("\n")+"\n")};
}

function skillName(resource: ResourceDetail) {
  const name=resource.title;
  return name.length<=64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && !/^(?:aux|con|nul|prn|com\d|lpt\d)$/.test(name)
    ? name : "sb-"+resource.id;
}

async function skillFiles(files: InstallationSource, resource: ResourceDetail, name: string) {
  const extras = resource.files.filter(item => item.path !== "SKILL.md");
  const entry = installedEntry(resource,name,extras.map(item=>item.path));
  const front=entry.match(/^\uFEFF?---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const meta=front && parse(front);
  if (meta?.name!==name || typeof meta.description!=="string" || !meta.description.trim()) {
    conflict("技能入口缺少可识别的名称或说明");
  }
  const parts: Part[] = [{path:"SKILL.md",bytes:Buffer.from(entry)}];
  for (const item of extras) {
    const bytes = await files.part(resource.id,item);
    parts.push({path:item.path,bytes});
  }
  return [".agents",".claude"].flatMap(dir=>parts.map(part=>({...part,path:dir+"/skills/"+name+"/"+part.path})));
}

function local(reason: string) {
  return {parts:[] as Part[],usage:"在项目清单中打开原资料。",impact:reason+"仅保存在本机，不写项目文件，不启动任务。"};
}

export async function adapt(files: InstallationSource, resource: ResourceDetail, client: AiTool, support: Support, previousName?:string) {
  const name = "sb-"+resource.id;
  const impact = "仅新增清单中的文件，可能出现在 Git 未跟踪文件中。不修改源码，不暂存或提交。";
  if (resource.type === "workflow") return local("在项目中启用工作流。");
  if (resource.type === "skill") {
    if (!support.skill) return {parts:[] as Part[],usage:"",impact:"无法确认 Codex 和 Claude Code 均支持项目技能。本次未安装。"};
    const slug=previousName ?? skillName(resource);
    const parts = await skillFiles(files,resource,slug);
    return {parts,impact,usage:`客户端识别后，Codex 用 $${slug}，Claude Code 用 /${slug}。`};
  }
  if (resource.missing.length) return local(resource.missing.join("。"));
  const agent = resource.draft!.agent!;
  if (!support.readOnlyAgent || agent.permissions.length !== 1 || agent.permissions[0] !== "read") {
    return local("无法确认该角色在客户端的只读约束。");
  }
  return {parts:[roleFile(client,name,agent)],impact,usage:`客户端识别后，在项目会话中指定只读子代理 ${name}。`};
}
