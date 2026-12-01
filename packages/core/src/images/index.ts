/**
 * 图床（docs/architecture.md 3.7 节）：单独的入口 @sololog/core/images。应用的主进程从这里引入 ImageService 注入 createCore；
 * @sololog/core 的主入口不引入它，MCP 的单文件里就没有传图的代码和 ali-oss。
 */
export { ImageService, type ImageDeps } from "./service.ts";
