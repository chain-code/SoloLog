import type { AiTool } from "../contract/ai.ts";
import type { InstallProbe } from "../contract/install.ts";
import { findTool, toolVersion } from "./tools.ts";

/** PROJ-05。Skill 依照已核对的稳定版目录约定，确认时还需重验两端版本和文件。Codex 子代理的 sandbox_mode 无法收窄父会话。 */
export function capabilities(client: AiTool, detected: string | null) {
  const version = detected || "版本待核实";
  const readOnlyAgent = client === "claude" && version === "2.1.353";
  const [major,minor,patch]=version.split(".").map(Number);
  const stable=/^\d+\.\d+\.\d+$/.test(version);
  const skill = stable && (client==="claude"
    ? major===2 && minor===1 && patch>=353
    : client==="codex" && major===0 && minor>=179);
  return { version, skill, readOnlyAgent };
}

export function installationProbe(dataDir:string, override?:string): InstallProbe {
  return async client => {
    const found = await findTool(client,override);
    const version = found && await toolVersion(client,found.path,dataDir);
    return capabilities(client,version);
  };
}
