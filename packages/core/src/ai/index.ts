/**
 * 应用内的 AI（docs/architecture.md 第 7 节）：单独的入口 @sololog/core/ai。应用的主进程从这里引入 AiService 注入 createCore；
 * @sololog/core 的主入口不引入它，MCP 的单文件里就没有拉起 AI 工具的代码。
 */
export { AiService, type AiDeps, type AskInput } from "./service.ts";
export { projectModel, type ProjectModel } from "./project.ts";
export { installationProbe } from "./install.ts";
