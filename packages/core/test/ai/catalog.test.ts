import { afterEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { aiEffortName, aiModel, supportsAiOptions, type AiStatus } from "../../src/contract/ai.ts";
import { probeModels } from "../../src/ai/catalog.ts";
import { aiSettingsSchema, settingsSchema } from "../../src/contract/settings.ts";
import { projectModel } from "../../src/ai/project.ts";
import * as tools from "../../src/ai/tools.ts";
import { aiCommand, findTools } from "../../src/ai/tools.ts";
import { runStreaming } from "../../src/jobs/process.ts";
import { cleanupTempDirs, fakeAiTool, tempDir } from "../helpers.ts";

vi.mock(import("../../src/jobs/process.ts"), async (original) => ({...await original(), runStreaming:vi.fn()}));
const exec = vi.mocked(runStreaming);
const response = (stdout: string) => ({stdout, exitCode:0, stderr:""});
const slug = "preview:alpha[1m]";
const row = (id: string, levels: string[]) => ({slug:id,visibility:"list",supported_reasoning_levels:levels.map(effort=>({effort}))});
const listing = JSON.stringify({models:[row(slug,["minimal","next","next","--bad","high\n"]),row(slug,["low"]),row("-unsafe",[]),row("new-model",[])]});

function mockCommands(version: string, raw?: string) {
  exec.mockImplementation(async (_, args) => {
    if (args.includes("--version") || args.includes("-V")) return response(version);
    if (args.includes("--bundled")) {
      if (raw === undefined) throw new Error("probe timed out");
      return response(raw);
    }
    return {...response(listing),exitCode:2};
  });
}

afterEach(async () => {
  exec.mockReset();
  await cleanupTempDirs();
});

it("AI-03 清单按型号去重和校验，保留合法新档位及无档位型号，命令失败不采纳输出", async () => {
  const dir = await tempDir("catalog");
  mockCommands("2.0.0",listing);
  const tools = await findTools(dir,await fakeAiTool());
  const status: AiStatus = {tool:"codex",tools};
  expect(tools.map(t=>t.models)).toEqual([[],[{id:slug,efforts:["minimal","next"]},{id:"new-model",efforts:[]}],[]]);
  expect(aiModel(status,"codex",slug)?.efforts).toEqual(["minimal","next"]);
  expect(aiModel(status,"claude",slug)).toBeUndefined();
  expect(aiModel(undefined,"claude",slug)).toBeUndefined();
  expect(aiModel({tool:"codex",tools:[]},"codex",slug)).toBeUndefined();
  expect(aiEffortName("next")).toBe("next");
  expect(aiEffortName("xhigh")).toBe("超高");
  expect(aiEffortName("max")).toBe("最高");
  expect(aiEffortName("off")).toBe("关闭");
  const options = {tool:"codex",model:slug} as const;
  expect(supportsAiOptions(options,status)).toBe(true);
  expect(supportsAiOptions({tool:"codex"},null)).toBe(true);
  expect(supportsAiOptions({tool:"codex",effort:"low"},status)).toBe(false);
  expect(supportsAiOptions({...options,effort:"next"},status)).toBe(true);
  expect(supportsAiOptions({...options,effort:"low"},status)).toBe(false);
  expect(supportsAiOptions({...options,model:"stale"},status)).toBe(false);
  expect(supportsAiOptions({...options,model:"new-model",effort:"next"},status)).toBe(false);
  expect(await fs.readdir(dir)).toEqual([]);
});

it("AI-03 重读失败只复用同路径同版本清单，成功以新清单为准", async () => {
  const dir = await tempDir("catalog");
  const command = await fakeAiTool();
  mockCommands("1.0.0",listing);
  const first = await findTools(dir,command);
  mockCommands("1.0.0");
  expect(await findTools(dir,command,first)).toEqual(first);
  expect((await findTools(dir,await fakeAiTool(),first))[1]?.models).toEqual([]);
  mockCommands("2.0.0","unrecognized");
  expect((await findTools(dir,command,first))[1]?.models).toEqual([]);
  mockCommands("1.0.0",JSON.stringify({models:[row("replacement",["xhigh"])]}));
  expect((await findTools(dir,command,first))[1]?.models).toEqual([{id:"replacement",efforts:["xhigh"]}]);
  const missing = await findTools(dir,dir,first);
  expect(missing).toEqual(["claude","codex","dsh"].map(tool=>({tool,path:null,version:null,outsidePath:false,models:[]})));
  expect(await fs.readdir(dir)).toEqual([]);
});

it("AI-03 只请求离线清单，拒绝非 DeepSeek 架构警告及缺少命令的调用", async () => {
  const dir = await tempDir("catalog");
  const command = await fakeAiTool();
  const signal = AbortSignal.timeout(20000);
  exec.mockResolvedValue({...response(listing),exitCode:1,stderr:"dsh: warning: schema"});
  expect(await probeModels("codex",command,dir,signal)).toBeNull();
  expect(exec).toHaveBeenCalledWith(command,["debug","models","--bundled"],expect.objectContaining({signal,input:undefined}));
  exec.mockResolvedValue({...response("invalid"),exitCode:1,stderr:"invalid schema"});
  expect(await probeModels("dsh",command,dir,signal)).toBeNull();
  exec.mockResolvedValue({...response("invalid"),exitCode:2,stderr:"dsh: warning: schema"});
  expect(await probeModels("dsh",command,dir,signal)).toBeNull();
  exec.mockResolvedValue({...response("invalid"),exitCode:1,stderr:"dsh: warning: schema"});
  expect(await probeModels("dsh",command,dir,signal)).toEqual([]);
  exec.mockResolvedValue(response(""));
  await probeModels("claude",command,dir,signal);
  const [,args,opts] = exec.mock.calls.at(-1)!;
  expect(args).toEqual(expect.arrayContaining(["--bare","--strict-mcp-config","--no-session-persistence","--tools",""]));
  expect(opts.env?.CLAUDE_CONFIG_DIR).toBe(opts.cwd);
  expect(opts.env?.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe("1");
  expect(opts.env?.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:1");
  expect(JSON.parse(opts.input!)).toEqual({type:"control_request",request_id:"1",request:{subtype:"initialize"}});
  const status: AiStatus = {tool:"codex",tools:[{tool:"codex",version:"1",path:command,outsidePath:false,models:[{id:slug,efforts:["next"]}]}]};
  expect(aiCommand({tool:"codex",model:slug,effort:"next"},status)).toEqual({command,version:"1"});
  expect(() => aiCommand({tool:"codex",model:slug,effort:"wrong"},status)).toThrow(/强度/);
  expect(() => aiCommand({tool:"dsh"},status)).toThrow(/没找到/);
});

it("AI-03 保存合法自定义档位，读取旧设置按字段保留", () => {
  const ai = {tool:"codex", model:slug, effort:"next"};
  expect(aiSettingsSchema.parse(ai)).toEqual(ai);
  expect(settingsSchema.parse({ai}).ai).toEqual(ai);
  expect(aiSettingsSchema.safeParse({tool:"dsh",effort:"low"}).success).toBe(false);
  expect(settingsSchema.parse({ai:{...ai,model:"--flag"}}).ai).toEqual({tool:"codex"});
  for (const effort of ["ultra","persistent","--bad","bad value"]) {
    expect(aiSettingsSchema.safeParse({...ai,effort}).success).toBe(false);
    expect(settingsSchema.parse({ai:{...ai,effort}}).ai).toEqual({tool:"codex",model:slug});
  }
  expect(settingsSchema.parse({ai:{...ai,tool:"missing"}}).ai).toEqual({tool:"claude"});
  expect(aiSettingsSchema.parse({tool:"claude",model:slug,effort:"max"}).effort).toBe("max");
});

it("PROJ-02 AI-03 复核档位后仍须丢弃客户端中止的提炼结果", async () => {
  const tool = "codex";
  const status: AiStatus = {tool,tools:[{tool,path:"fake",version:"1",outsidePath:false,models:[{id:slug,efforts:["next"]}]}]};
  const ask = projectModel(await tempDir("project"),async()=>status);
  const run = vi.spyOn(tools,"runTool").mockResolvedValue({stopped:true,text:"未完成",usage:null});
  try {
    const input = {tool,model:slug,prompt:"提炼",signal:new AbortController().signal} as const;
    await expect(ask({...input,effort:"high"})).rejects.toThrow(/强度/);
    expect(run).not.toHaveBeenCalled();
    await expect(ask({...input,effort:"next"})).rejects.toMatchObject({code:"cancelled"});
    expect(run).toHaveBeenCalledWith(expect.objectContaining({model:slug,effort:"next",web:false}));
  } finally {
    run.mockRestore();
  }
});
