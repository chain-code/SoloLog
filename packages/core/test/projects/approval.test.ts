import { expect, it } from "vitest";
import type { ProjectOriginal } from "../../src/contract/projects.ts";
import { approved } from "../../src/projects/domain/approval.ts";

const item: ProjectOriginal = {
  id:"project-item", title:"检查", type:"skill", version:"source-1", client:"codex", subproject:"", description:"",
  files:[], entries:[], related:[],
  draft:{id:"draft", title:"检查", type:"skill", body:"", folder:"", private:true,
    skill:{scenario:"",inputs:"",result:"",steps:[],example:""}},
};

it("PROJ-09 只有已比较并确认同一库内版本的原件可覆盖，失败后也要重新比较", () => {
  const changed = {...item,library:{id:"entry",state:"diff" as const,version:"library-2"}};
  const viewed = new Set(["other"]);
  expect(()=>approved(changed,viewed,"library-2")).toThrow("请先查看变更并确认更新库中版本");
  viewed.add(item.id);
  expect(()=>approved(changed,viewed,"library-1")).toThrow("请先查看变更并确认更新库中版本");
  expect(()=>approved(changed,viewed,"library-2")).toThrow("请先查看变更并确认更新库中版本");
  viewed.add(item.id);
  approved(changed,viewed,"library-2");
  expect(viewed).toEqual(new Set(["other"]));
  expect(()=>approved(changed,viewed,"library-2")).toThrow("请先查看变更并确认更新库中版本");
});

it("PROJ-09 新条目与已收录同版本的条目都拒绝沿用旧确认", () => {
  const stored = {...item,library:{id:"entry",state:"in" as const,version:"library-1"}};
  for (const row of [item,stored]) {
    const viewed = new Set([item.id]);
    approved(row,viewed);
    expect(()=>approved(row,viewed,"library-1")).toThrow("项目清单已失效，请刷新后重试");
    expect(viewed.has(row.id)).toBe(true);
  }
});
