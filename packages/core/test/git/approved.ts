import { settingsSchema } from "../../src/contract/settings.ts";
import { verifyInventory } from "../../src/library/application/inventory.ts";
import { silentLogger } from "../../src/logger.ts";
import { sourceCommands, uploadJob } from "../../src/upload/service.ts";
import { VaultSession } from "../../src/vault/session.ts";
import { runJob } from "../jobRun.ts";

/** 每次都用当前资料清单重新核对，测试远端为本机裸仓库。 */
export async function upload(vaultPath: string) {
  const session = new VaultSession(silentLogger, false, () => {});
  const settings = settingsSchema.parse({ vaultPath });
  const { token } = await sourceCommands(session, () => vaultPath, () => settings, verifyInventory).changes();
  const job = uploadJob(settings, session, verifyInventory, { token, access: "private" });
  return runJob(job.kind, job.run);
}
