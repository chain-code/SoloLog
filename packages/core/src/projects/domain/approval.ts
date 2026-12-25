import type { ProjectOriginal } from "../../contract/projects.ts";
import { conflict } from "../../contract/errors.ts";

export function approved(item:ProjectOriginal,compared:Set<string>,confirmation?:string) {
  if (item.library?.state!=="diff") {
    if (confirmation) conflict("项目清单已失效，请刷新后重试");
    return;
  }
  if (!compared.delete(item.id) || confirmation!==item.library.version) {
    conflict("请先查看变更并确认更新库中版本");
  }
}

