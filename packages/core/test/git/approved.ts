import { settingsSchema } from "../../src/contract/settings.ts";
import { silentLogger } from "../../src/logger.ts";
import { sourceCommands, uploadJob } from "../../src/upload/service.ts";
import { VaultSession } from "../../src/vault/session.ts";
import { runJob } from "../jobRun.ts";

/** 每次都用本次 Git 变更重新核对，测试远端为本机裸仓库。 */
export async function upload(vaultPath: string, access: "private" | "public" = "private") {
  const session = new VaultSession(silentLogger, false, () => {});
  const settings = settingsSchema.parse({ vaultPath });
  const { token } = await sourceCommands(session, () => vaultPath, () => settings).changes();
  const job = uploadJob(settings, session, { token, access });
  return runJob(job.kind, job.run);
}
