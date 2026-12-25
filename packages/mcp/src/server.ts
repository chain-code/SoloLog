import { McpServer } from "@modelcontextprotocol/server";
import type { Core } from "@sololog/core";
import { registerTools } from "./tools.ts";

/** 告诉模型这个服务是什么、有哪些约定；只读时不提修改（M-4） */
function instructions(readOnly: boolean): string {
  const lines = [
    "这是 SoloLog 的知识库：一个 Hugo 博客的内容仓库，文章是 docs/ 下的 Markdown 文件，路径都相对 docs/。",
    "标「私有」的文章不会发布到博客。",
  ];
  if (readOnly) {
    lines.push(
      "这个服务是只读的：只能搜索、读取，不能新建、修改。",
      "要了解这个知识库是做什么的、目录怎么分层，用 read_guide 读它的约定。",
    );
  } else {
    lines.push(
      "新建、修改文章前先用 read_guide 读这个知识库的约定（是做什么的、目录怎么分层、文章怎么写），按约定做。",
      "新建的文章默认私有；只能建在目录树里已有的目录里。",
      "改文章之前先 read_note 拿到版本号，update_note 时带上；文件在那之后被改过会被拒绝，重新读一次再改。",
      "没有删除、移动、重命名；不能改首页和目录页。",
    );
  }
  return lines.join("\n");
}

/** MCP 服务（M-1，docs/architecture.md 第 8 节）：按只读与否登记工具（M-4） */
type Options={readOnly:boolean;version:string;token?:string};
export async function connectedServer(core:Core, options:Options) {
  await core.mcp.connect(options)();
  return createServer(core,options);
}

export function createServer(core: Core, options: Options): McpServer {
  const server = new McpServer({ name: "sololog", version: options.version }, { capabilities: { tools: {} }, instructions: instructions(options.readOnly) });
  registerTools(server, core, options);
  return server;
}
