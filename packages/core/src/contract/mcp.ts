import { z } from "zod";
import { resourceType } from "./resources.ts";

const key = z.object({ sourceId: z.uuid(), binding: z.uuid() }).strict();
/** 读取本机登记只提取当前权限。无工具的客户端也要允许本人撤销。 */
export const storedMcpRights = z.object({
  name: z.string().trim().min(1).max(80),
  read: z.array(resourceType).max(6), includePrivate: z.boolean(), capture: z.boolean(),
  write: z.boolean(), publish: z.boolean(),
}).refine(value => !value.write || value.read.includes("article"), "写文章还需勾选读取文章")
  .refine(value => !value.publish || value.write, "改为公开还需勾选文章写入");

export const mcpRights = storedMcpRights.strict()
  .refine(value => value.read.length > 0 || value.capture, "请选择读取类型或允许投递");

export const mcpInputs = {
  "mcp.migrate": key.extend({ legacy: z.string().trim().min(1).max(500), confirmed: z.literal(true) }),
  "mcp.register": key.extend({ rights: mcpRights, originalToken: z.string().trim().regex(/^[0-9a-f]{64}$/, "请核实原客户端配置中的凭据").optional() }),
  "mcp.change": key.extend({ id: z.hash("sha256"), rights: mcpRights }),
  "mcp.revoke": key.extend({ id: z.hash("sha256") }),
};

export type McpRights = z.infer<typeof mcpRights>;
export interface McpClient { id: string; rights: McpRights; tools: string[] }
export interface McpView {
  sourceId: string;
  binding: string;
  root: string;
  managed: boolean;
  clients: McpClient[];
}

export const noteReaders = ["search_notes", "read_note", "list_tree", "read_guide"] as const;
const noteWriters = ["create_note", "update_note"];
const assetReaders = ["search_assets", "read_asset", "list_relations"];
const captures = ["capture_asset", "get_capture_status"];

export const mcpToolGroups=[
  {title:"文章读取",tools:noteReaders,description:"搜索和阅读文章、目录与指南"},
  {title:"资料查询",tools:assetReaders,description:"按授权范围查找资料、正文及关联"},
  {title:"收集箱投递",tools:captures,description:"投递私有待办、查询处理状态"},
  {title:"文章写入",tools:noteWriters,description:"新建和更新文章，公开需另行授权"},
];

/** MCP-01 工具上限和管理面板同源。改为公开只在写文章时检查，没有单独的工具。 */
export function mcpTools(rights: McpRights, readOnly = false, registered = true): string[] {
  const tools: string[] = rights.read.includes("article") ? [...noteReaders] : [];
  if (readOnly) return tools;
  if (tools.length && rights.write) tools.push(...noteWriters);
  if (registered && rights.read.length) tools.push(...assetReaders);
  if (registered && rights.capture) tools.push(...captures);
  return tools;
}
