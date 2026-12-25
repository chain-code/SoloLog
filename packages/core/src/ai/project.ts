import type { ProjectModel } from "../model.ts";
import type { AiStatus } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import { aiCommand, runTool } from "./tools.ts";

export type { ProjectModel } from "../model.ts";

/** PROJ-02 与测试调用共用无工具模式。只传本轮选定的证据，不继承侧栏的资料、历史和检索工具。 */
export function projectModel(dataDir: string, status: () => Promise<AiStatus>): ProjectModel {
  return async ({ tool, model, effort, prompt, signal }) => {
    const {command} = aiCommand({tool, model, effort}, await status());
    const result = await runTool({ tool, model, effort, command, dataDir, prompt, signal, web: false });
    if (result.stopped || signal.aborted) throw new AppError("cancelled", "已停止项目提炼");
    return result.text;
  };
}
