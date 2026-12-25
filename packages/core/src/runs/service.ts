import type { RunDependencies as Capabilities } from "./dependencies.ts";
import { createRunner } from "./application/runner.ts";
import { receipts } from "./infrastructure/receipts.ts";

export type RunDependencies = Capabilities & {dataDir:string};

export function createRuns(capabilities: RunDependencies) {
  // 绑定和模型可用性每次重验，保留宿主提供的实时端口。
  return createRunner(capabilities,receipts(capabilities.dataDir));
}
