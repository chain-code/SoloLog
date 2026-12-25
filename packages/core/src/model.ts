import type { AiTool, AiEffort } from "./contract/ai.ts";

/** 各用例只获得无工具模型推理端口。 */
export type ProjectModel = (input: {
  tool: AiTool; model?: string; effort?: AiEffort; prompt: string; signal: AbortSignal;
}) => Promise<string>;
