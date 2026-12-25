import type { CommandArgs } from "../contract/commands.ts";
import type { Settings } from "../contract/settings.ts";
import { inspectRepo } from "../git/git.ts";
import { checkConnections } from "../settings/vaultCheck.ts";
import { checkSite } from "./deploy.ts";
import { checkManagedSite } from "./identity.ts";
export { buildArgs } from "./deploy.ts";

export async function checkPublication(input: CommandArgs<"settings.checkSite">,settings:Settings, themePath?:string) {
  const checked = await checkConnections(input, settings, inspectRepo);
  await checkManagedSite(checked.vaultPath,checked.hugoProjectPath,input.buildCommand);
  return checkSite({
    hugoRoot: checked.hugoProjectPath ?? "",
    deployRoot: checked.deployRepoPath ?? "",
    buildCommand: input.buildCommand,
  }, themePath ?? "", checked.deployBranch ?? "");
}
