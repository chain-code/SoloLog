import { AppError } from "../contract/errors.ts";
import { executionAccess } from "../library/execution.ts";

type Host = Parameters<typeof executionAccess>[0] & { openWebsite?(url:string):Promise<void> };

export function createRunResources({openWebsite,...host}:Host) {
  async function open(url:string) {
    if (!openWebsite) throw new AppError("not_configured","无法打开网站");
    await openWebsite(url);
  }

  return { ...executionAccess(host),open };
}
