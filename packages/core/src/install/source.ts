import type { InstallationSource } from "../library/installation.ts";
import type { ResourceDetail } from "../contract/library.ts";
import { type ResourceRef } from "../contract/resources.ts";
export interface Requirement {
  ref: ResourceRef;
  title: string;
  version: string;
  problem: string;
}

// 工作流的执行者可能是 Agent，连同它声明的 Skill 和工具一起核对。
export async function requirements(files: InstallationSource, source: ResourceDetail) {
  const seen = new Set<string>();
  const queue = [...source.dependencies];
  const result: Requirement[] = [];
  for (const ref of queue) {
    const key = `${ref.type} · ${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const item = await files.original(ref).catch(()=>undefined);
    if (!item) {
      result.push({ref,title:key,version:"",problem:"缺少依赖或原件异常："+key});
      continue;
    }
    queue.push(...item.dependencies);
    const problem = item.draft!.tool?.kind === "file" ? "无法核实文件工具的运行条件："+item.title : "";
    result.push({ref,title:item.title,version:item.version,problem});
  }
  return result;
}
