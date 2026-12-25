import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { installInputs } from "../../src/contract/install.ts";

it("PROJ-04 只接受正式资源引用、已登记项目和候选客户端，不允许外部传入文件清单", () => {
  const binding = randomUUID(), projectId = randomUUID(), ticket = randomUUID();
  const plan = { binding,projectId,client:"codex",ref:{ type:"skill",id:randomUUID() } };
  const request = installInputs["install.plan"];
  expect(request.parse(plan)).toEqual(plan);
  for (const override of [{client:"shell"},{paths:["code.ts"]},{ref:{ type:"tool",id:randomUUID() }},{ref:{ type:"agent",id:"../bad" }}]) {
    expect(request.safeParse({ ...plan,...override }).success).toBe(false);
  }
  expect(installInputs["install.confirm"].safeParse({ticket,confirmed:false}).success).toBe(false);
  expect(installInputs["install.cancel"].parse({ticket})).toEqual({ticket});
  expect(installInputs["install.unbind"].safeParse({projectId}).success).toBe(false);
  expect(installInputs["install.list"].parse({binding,projectId})).toEqual({binding,projectId});
});
