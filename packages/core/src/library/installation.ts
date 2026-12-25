import { implementation } from "./catalog/implementation.ts";
import type { AiTool } from "../contract/ai.ts";
import { conflict } from "../contract/errors.ts";
import { packageType, type ResourceRef } from "../contract/resources.ts";
import type { SkillFile } from "../contract/workspace.ts";
import type { WorkspaceAccess } from "../vault/access.ts";
import { inspectFormat } from "../vault/format.ts";
import { packageKey } from "./catalog/records.ts";
import { readPackage } from "./catalog/packages.ts";

export { installedEntry } from "./catalog/installedEntry.ts";

/** PROJ-04 安装期间只提供整包复验、组成文件和来源校验，仓锁及恢复日志不出资料模块。 */
export function installationAccess(access:WorkspaceAccess) {
  return <T>(binding:string, read:(source:InstallationSource)=>Promise<T>) =>
    access(binding,files=>read({
      check:()=>files.check(),
      async sourceId() {
        const { sourceId } = await inspectFormat(files.root);
        if (!sourceId) conflict("请先核对资料仓库");
        return sourceId;
      },
      async original(ref,client){
        const item=await readPackage(files,packageType.parse(ref.type),ref.id);
        return client?implementation(files,item,client):item;
      },
      part:(id,part)=>files.verified(packageKey(id,part.path),part),
    }));
}

export interface InstallationSource {
  check():void;
  sourceId():Promise<string>;
  original(ref:ResourceRef,client?:AiTool):ReturnType<typeof readPackage>;
  part(id:string,part:SkillFile):Promise<Buffer>;
}
