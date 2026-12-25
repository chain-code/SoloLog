import type { Registered } from "../settings/projects.ts";
import { active, ledger } from "./records.ts";

/** PROJ-07 仅提供已核实项目及来源下的副本映射，不返回账本或文件。 */
export function installedOrigins(dataDir:string) {
  const records = ledger(dataDir);
  return async (project:Registered, sourceId:string) => {
    const matches = new Map<string,string>();
    for (const row of active(await records.read(),project,sourceId)) {
      for (const file of row.items) {
        const key = row.ref.type + ":" + file.path;
        if (!matches.has(key)) matches.set(key,row.ref.id);
      }
    }
    return (type:string,path:string) => matches.get(type + ":" + path);
  };
}
