import type { ProjectOriginal } from "../contract/projects.ts";
import type { WorkspaceAccess } from "../vault/access.ts";
import { inspectFormat } from "../vault/format.ts";
import { compareAsset, locate, storeAsset, type Selection } from "./application/originals.ts";
import type { History } from "./history/service.ts";

export { textContent } from "./history/service.ts";
export { projectSkill } from "./catalog/skill.ts";
export type { ProjectCaptures } from "./intake/capture.ts";

type Lookup = (type:string,path:string)=>string|undefined;

/** PROJ-09 选中单项的读取证明由项目提供，正式身份、比较与提交由资料库维护。 */
export function originalCatalog(access:WorkspaceAccess,history:History) {
  return {
    locate(binding:string, items:ProjectOriginal[], projectId:string, identities:Map<string,string>,
      origins:(sourceId:string)=>Promise<Lookup>) {
      return access(binding,async files=>{
        const {sourceId} = await inspectFormat(files.root);
        const installed = sourceId ? await origins(sourceId) : () => undefined;
        return locate(files,items,installed,projectId,identities);
      });
    },
    compare(choice:Selection) {
      return access(choice.binding,files=>compareAsset(files,choice));
    },
    store(choice:Selection) {
      return access(choice.binding,(files,journal)=>storeAsset(files,journal,choice,history));
    },
  };
}

export type OriginalCatalog = ReturnType<typeof originalCatalog>;
