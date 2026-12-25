export * from "./contract/index.ts";
export type { McpScope } from "./workspace/access.ts";
export type { AssetScope } from "./library/authorized.ts";
export {
  createCore,
  type Core,
  type CoreEvents,
  type CoreMode,
  type CoreOptions,
  type SettingsPatch,
} from "./context.ts";
export type { SearchIndex } from "./index/service.ts";
export { type IndexWorkerData, serveIndexInWorker, WorkerIndex } from "./index/worker.ts";
export { withExtraPaths } from "./jobs/process.ts";
export type { AiBackend, AiFactory } from "./ai/backend.ts";
export { consoleLogger, silentLogger, type Logger } from "./logger.ts";
export type { Platform } from "./platform.ts";
export type { SecretCipher } from "./settings/secrets.ts";
export { APP_DIR_NAME, resolveDataDir } from "./settings/dataDir.ts";
export type { VaultAsset } from "./vault/assets.ts";
export { GUIDE_FILE } from "./vault/guide.ts";
export { isInsideRoot } from "./vault/paths.ts";
