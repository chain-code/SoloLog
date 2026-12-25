import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { validateAgent } from "../../src/library/domain/agent.ts";
import type { ResourceRef } from "../../src/contract/resources.ts";
import { validateTool } from "../../src/library/domain/tool.ts";
import { validateWorkflow } from "../../src/library/domain/workflow.ts";

const id = randomUUID();
const tool = { kind:"url" as const,url:"http://example.org/page",purpose:"示例",version:"",platform:"",usage:"",output:"" };
const file = { ...tool,kind:"file" as const,url:"",version:"1",platform:"win",usage:"打开",output:"结果" };
const exe = { size:1, digest:"a".repeat(64), path:"tool.exe",purpose:"程序" };

it("RES-01 两类工具的地址和文件不能互相替代", () => {
  expect(() => validateTool(tool,[])).not.toThrow();
  expect(() => validateTool(file,[exe])).not.toThrow();
  for (const url of ["","非地址","ftp://host","https://u@host/","https://:pass@host/"]) {
    expect(() => validateTool({ ...tool,url },[])).toThrow(/网址/);
  }
  expect(() => validateTool({ ...tool,purpose:" " },[])).toThrow(/用途/);
  expect(() => validateTool(tool,[exe])).toThrow(/文件/);
  expect(() => validateTool({ ...file,url:tool.url },[exe])).toThrow(/网址/);
  expect(() => validateTool(file,[])).toThrow(/原件/);
  expect(() => validateTool(file,[exe,{ ...exe,size:0 }])).toThrow(/原件/);
  expect(() => validateTool({ ...file,platform:" " },[exe])).toThrow(/平台/);
  expect(() => validateTool({ ...file,version:"",usage:"",output:"" },[exe])).not.toThrow();
  expect(() => validateTool({ ...file,version:"",usage:"",output:"",purpose:" " },[exe])).toThrow(/用途/);
  expect(() => validateTool({ ...file,purpose:"" },[exe])).not.toThrow();
});

it("RES-04 权限和引用是结构化定义，只允许同一能力出现一次", () => {
  const agent = { role:"值班", instructions:"记录现象",example:"", permissions:[] };
  const tool: ResourceRef = { type:"tool",id:randomUUID() };
  const check = (...dependencies: ResourceRef[]) => validateAgent({ ...agent,dependencies },id);
  expect(() => check(tool,{ type:"skill",id:randomUUID() })).not.toThrow();
  expect(() => check(tool,tool)).toThrow(/引用/);
  expect(() => check({ ...tool,id })).toThrow(/引用/);
  expect(() => check({ ...tool,id:"无效" })).toThrow(/引用/);
  expect(() => check({ ...tool,type:"agent" })).toThrow(/引用/);
  expect(() => validateAgent({ ...agent,role:" ",dependencies:[] },id)).toThrow(/职责/);
  expect(() => validateAgent({ ...agent,instructions:" ",dependencies:[] },id)).toThrow(/指令/);
});

it("RES-05 人工确认不需执行者，错误要定位到第二步", () => {
  const step = { executor:null, action:"确认",output:"记录" };
  const flow = { goal:"交接", input:"问题",steps:[step] };
  expect(() => validateWorkflow(flow,id)).not.toThrow();
  expect(() => validateWorkflow({ ...flow,goal:" " },id)).toThrow(/目标/);
  expect(() => validateWorkflow({ ...flow,input:" " },id)).toThrow(/输入/);
  expect(() => validateWorkflow({ ...flow,steps:[] },id)).toThrow(/步骤/);
  const check = (executor: ResourceRef) => validateWorkflow({ ...flow,steps:[step,{ ...step,executor }] },id);
  for (const type of ["agent","tool","skill"] as const) {
    expect(() => check({ type,id:randomUUID() })).not.toThrow();
  }
  expect(() => check({ type:"tool",id })).toThrow(/步骤 2/);
  expect(() => check({ type:"tool",id:"x" })).toThrow(/步骤 2/);
  expect(() => check({ type:"workflow",id:randomUUID() })).toThrow(/步骤 2/);
  for (const key of ["action","output"]) {
    expect(() => validateWorkflow({ ...flow,steps:[step,{ ...step,[key]:" " }] },id)).toThrow(/步骤 2/);
  }
});
