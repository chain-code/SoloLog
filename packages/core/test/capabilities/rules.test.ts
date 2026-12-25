import {expect,it} from "vitest";
import {commandInputs} from "../../src/contract/commands.ts";
import {runInputs} from "../../src/contract/runs.ts";

it("CAP-01 独立任务不能借正式工作流协议运行",()=>{
  const binding=crypto.randomUUID();
  const input={binding,ref:{type:"capability",id:crypto.randomUUID()},version:"1",references:[],input:"x"};
  expect(runInputs["runs.prepare"].safeParse(input).success).toBe(false);
  expect(commandInputs).not.toHaveProperty("capabilities.save");
  expect(Object.hasOwn(commandInputs,"runs.previewTask")).toBe(false);
  expect(Object.hasOwn(commandInputs,"projects.adopt")).toBe(false);
});
