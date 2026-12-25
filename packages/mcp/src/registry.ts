import type { McpServer, Tool } from "@modelcontextprotocol/server";
import type { Core, McpScope } from "@sololog/core";
import { z } from "zod";

export interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface Connection { readOnly: boolean; token?: string }

const listed = z.looseObject({
  type: z.literal("object"), properties: z.record(z.string(), z.json()).optional(), required: z.array(z.string()).optional(),
});

/** SDK 负责入参校验与调用，工具清单按本次有效的登记动态生成。 */
export function registry(server: McpServer, core: Core, options: Connection) {
  const current = core.mcp.connect(options);
  const all: Tool[] = [];
  function registerTool<S extends z.ZodObject>(
    name: string,
    config: { title: string; description: string; inputSchema: S; annotations: Tool["annotations"] },
    run: (args: z.output<S>, scope: McpScope) => Promise<ToolResult>,
  ) {
    const schema = z.toJSONSchema(config.inputSchema, { io: "input", target: "draft-2020-12" });
    all.push({ ...config, name, inputSchema: listed.parse(schema) });
    const inputSchema: z.ZodObject = config.inputSchema;
    server.registerTool(name, { ...config, inputSchema }, async args => {
      const grant = await current();
      if (!grant.tools.includes(name)) throw new Error("未获本工具授权，请在 MCP 服务中核实登记与权限");
      const result = await run(config.inputSchema.parse(args), grant);
      await grant.verify();
      for (const part of result.content) core.mcp.checkOutput(part.text);
      return result;
    });
  }
  function finish() {
    server.server.removeRequestHandler("tools/list");
    server.server.setRequestHandler("tools/list", async () => {
      const active = await current();
      return { tools: all.filter(tool => active.tools.includes(tool.name)) };
    });
  }
  return { registerTool, finish };
}
