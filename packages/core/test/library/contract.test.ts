import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { commandInputs, draftSchema } from "../../src/contract/index.ts";

it("RES-01 RES-04 RES-05 新待办不能传执行参数或任意权限", () => {
  const draft = { id: randomUUID(), title: "", body: "", private: true, folder: "",
    skill: { scenario: "", inputs: "", result: "", steps: [], example: "" } };
  for (const type of ["tool", "agent", "workflow"]) expect(draftSchema.safeParse({ ...draft, type }).success).toBe(true);
  const agent = { role: "校对", instructions: "", permissions: ["sudo"], dependencies: [], example: "" };
  expect(draftSchema.safeParse({ ...draft, type: "agent", agent }).success).toBe(false);
  expect(draftSchema.safeParse({ ...draft, type: "workflow", command: "run" }).success).toBe(false);
});

it("RES-09 HIST-01 删除和还原必须匹配预览计划且明确确认", () => {
  for (const name of ["library.remove", "library.restore"] as const) {
    const input = { binding: randomUUID(), token: randomUUID(), confirmed: true };
    expect(commandInputs[name].safeParse(input).success).toBe(true);
    expect(commandInputs[name].safeParse({ ...input, confirmed: false }).success).toBe(false);
    expect(commandInputs[name].safeParse({ ...input, path: "other" }).success).toBe(false);
  }
});
