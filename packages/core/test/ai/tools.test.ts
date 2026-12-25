import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as programs from "../../src/jobs/process.ts";
import { dshInstallPaths, findTool, findTools, runTool } from "../../src/ai/tools.ts";
import type { AiActivity, AiTool } from "../../src/contract/ai.ts";
import { cleanupTempDirs, fakeAiTool, tempDir } from "../helpers.ts";
import { capabilities, installationProbe } from "../../src/ai/install.ts";
import { projectModel } from "../../src/ai/project.ts";

/** 假工具每次被拉起时记下的（fake-ai-cli.mjs） */
interface Call {
  tool: AiTool;
  web: boolean;
  args: string[];
  prompt: string;
  cwd: string;
  cwdFiles: string[];
  pid: number;
}

let dataDir: string;
let command: string;
let scriptFile: string;
let logFile: string;
const saved = { script: process.env.FAKE_AI_SCRIPT, log: process.env.FAKE_AI_LOG };

beforeEach(async () => {
  dataDir = await tempDir("data");
  command = await fakeAiTool();
  const dir = await tempDir("fake-ai");
  scriptFile = path.join(dir, "script.json");
  logFile = path.join(dir, "calls.jsonl");
  process.env.FAKE_AI_SCRIPT = scriptFile;
  process.env.FAKE_AI_LOG = logFile;
});

afterEach(async () => {
  process.env.FAKE_AI_SCRIPT = saved.script;
  process.env.FAKE_AI_LOG = saved.log;
  if (saved.script === undefined) delete process.env.FAKE_AI_SCRIPT;
  if (saved.log === undefined) delete process.env.FAKE_AI_LOG;
  await cleanupTempDirs();
});

async function script(...replies: Array<Record<string, unknown>>): Promise<void> {
  await fs.writeFile(scriptFile, JSON.stringify({ replies }));
}

/** 假 codex 的 mcp list：登记着哪些 MCP 服务，或者列的时候报什么错 */
async function codexServers(servers: { mcpServers?: string[]; mcpListError?: string }): Promise<void> {
  await fs.writeFile(scriptFile, JSON.stringify(servers));
}

async function calls(): Promise<Call[]> {
  const text = await fs.readFile(logFile, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Call);
}

function run(
  tool: AiTool,
  options: { prompt?: string; web?: boolean; signal?: AbortSignal; onDelta?: (text: string) => void; onActivity?: (activity: AiActivity) => void; noOutputMs?: number } = {},
) {
  return runTool({
    tool,
    command,
    prompt: options.prompt ?? "问题",
    web: options.web ?? false,
    dataDir,
    signal: options.signal ?? new AbortController().signal,
    ...(options.onDelta ? { onDelta: options.onDelta } : {}),
    ...(options.onActivity ? { onActivity: options.onActivity } : {}),
    ...(options.noOutputMs ? { noOutputMs: options.noOutputMs } : {}),
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

it("PROJ-02 三种客户端只收取选中的证据，禁用网页和文库连接，不以项目为工作目录", async () => {
  const status = {tool:"codex" as const, tools:await findTools(dataDir, command)};
  const ask = projectModel(dataDir, async () => status);
  const signal = new AbortController().signal;
  const prompt = "仅本次证据";
  await script({ text:"项目预览" });
  for (const tool of ["claude","codex","dsh"] as const) {
    expect(await ask({ tool,prompt,signal })).toBe("项目预览");
  }
  const log = await calls();
  expect(log.length).toBe(3);
  for (const call of log) {
    expect(call.prompt).toBe(prompt);
    expect(call.web).toBe(false);
    expect(call.args.join(" ")).not.toContain("--vault");
    expect(existsSync(call.cwd)).toBe(false);
  }
  await expect(ask({ tool:"dsh",effort:"high",prompt,signal })).rejects.toThrow(/强度/);
  await expect(ask({ tool:"codex",prompt,signal:AbortSignal.abort() })).rejects.toMatchObject({code:"cancelled"});
  await expect(ask({tool:"codex",model:"codex-local-test",effort:"high",prompt,signal})).rejects.toThrow(/强度/);
  expect(await calls()).toHaveLength(3);
  expect(await ask({tool:"codex",model:"codex-local-test",effort:"xhigh",prompt,signal})).toBe("项目预览");
  expect((await calls()).at(-1)?.args).toContain("model_reasoning_effort=xhigh");
  await expect(projectModel(dataDir,async () => ({tool:"claude",tools:[]}))({ tool:"claude",prompt,signal })).rejects.toMatchObject({ code:"command_not_found" });
});

describe("拉起 AI 工具（A-1、A-2，docs/architecture.md 7.1 节）", () => {
  it("A-1 提示词从标准输入给；工作目录是数据目录下新建的空临时目录，用完删掉；三个工具的回答、用量都翻成统一的样子", async () => {
    await script({ text: "这是回答。" });
    const deltas: string[] = [];
    const prompt = `很长的提示词，带 "引号" 和换行\n${"内容".repeat(5000)}`;
    const claude = await run("claude", { prompt, onDelta: (text) => deltas.push(text) });
    expect(claude).toEqual({ text: "这是回答。", usage: { input: 125, output: 30 }, model: "claude-opus-5-5", stopped: false });
    expect(deltas.join("")).toBe("这是回答。");
    expect(await run("codex")).toEqual({ text: "这是回答。", usage: { input: 1000, output: 20 }, stopped: false });
    expect(await run("dsh")).toEqual({ text: "这是回答。", usage: { input: 125, output: 30 }, stopped: false });
    const [first, second, third] = await calls();
    expect(first?.prompt).toBe(prompt);
    for (const call of [first, second, third]) {
      expect(await fs.realpath(path.dirname(path.dirname(call?.cwd ?? "")))).toBe(await fs.realpath(path.join(dataDir, "tmp")));
      expect(call?.cwdFiles).toEqual([]);
      expect(existsSync(call?.cwd ?? "")).toBe(false);
    }
    // DeepSeek Harness 叠加的配置放在工作目录外面，和工作目录在同一个临时目录里。
    // 假工具记下的工作目录在 macOS 上是解析过链接的（/private/var/…），所以分开比：上两级是 tmp，所在的临时目录同名
    const patch = third?.args[third.args.indexOf("--patch") + 1] ?? "";
    expect(path.dirname(path.dirname(patch))).toBe(path.join(dataDir, "tmp"));
    expect(path.basename(path.dirname(patch))).toBe(path.basename(path.dirname(third?.cwd ?? "")));
    expect(await fs.readdir(path.join(dataDir, "tmp"))).toEqual([]);
  });

  it("A-1 要联网时才放开网页搜索、抓取，不联网时（「测试」）一个工具都没有", async () => {
    for (const tool of ["claude", "codex", "dsh"] as const) {
      await run(tool, { web: false });
      await run(tool, { web: true });
    }
    expect((await calls()).map((call) => `${call.tool}:${call.web}`)).toEqual([
      "claude:false",
      "claude:true",
      "codex:false",
      "codex:true",
      "dsh:false",
      "dsh:true",
    ]);
  });

  it("A-2 正在做什么：三个工具上网时都交给 onActivity，开始搜索、搜完回到思考；回答照常", async () => {
    await script({ text: "答案。", search: "IPFS 2026" });
    for (const tool of ["claude", "codex", "dsh"] as const) {
      const activities: AiActivity[] = [];
      expect((await run(tool, { web: true, onActivity: (activity) => activities.push(activity) })).text, tool).toBe("答案。");
      // Codex 开始搜索时还没有搜索词
      expect(activities, tool).toEqual([tool === "codex" ? { kind: "search" } : { kind: "search", query: "IPFS 2026" }, { kind: "thinking" }]);
    }
  });

  it("A-1 Codex 登记的 MCP 服务：先列出来，拉起时逐个关掉；列不出来就不拉起它，说明原因", async () => {
    await codexServers({ mcpServers: ["sololog", "my-server"] });
    await run("codex");
    const [call] = await calls();
    expect(call?.args).toContain("mcp_servers.sololog.enabled=false");
    expect(call?.args).toContain("mcp_servers.my-server.enabled=false");
    await codexServers({ mcpListError: "config.toml 写错了" });
    await expect(run("codex")).rejects.toMatchObject({
      code: "ai_error",
      message: "列不出 Codex 登记的 MCP 服务，没法关掉它们，所以没有提问：config.toml 写错了",
    });
    await codexServers({ mcpServers: ["带 空格"] });
    await expect(run("codex")).rejects.toMatchObject({ code: "ai_error" });
    expect(await calls()).toHaveLength(1);
    // 列的时候点了停止：不拉起
    await codexServers({ mcpServers: [] });
    expect(await run("codex", { signal: AbortSignal.abort() })).toEqual({ text: "", usage: null, stopped: true });
    expect(await calls()).toHaveLength(1);
  });

  it("A-2 答完了进程不退：过几秒结束它，回答照样算数；这时候点停止也算答完", async () => {
    await script({ text: "答完了。", linger: true });
    expect(await run("codex")).toEqual({ text: "答完了。", usage: { input: 1000, output: 20 }, stopped: false });
    const controller = new AbortController();
    const result = run("dsh", { signal: controller.signal });
    await expect.poll(async () => (await calls()).length, { timeout: 5000 }).toBe(2);
    setTimeout(() => controller.abort(), 800);
    expect(await result).toEqual({ text: "答完了。", usage: { input: 125, output: 30 }, stopped: false });
    for (const call of await calls()) {
      await expect.poll(() => alive(call.pid), { timeout: 5000 }).toBe(false);
    }
  });

  it("A-2 停止：结束工具的进程树，已经收到的文字交回来", async () => {
    await script({ text: "第一句。第二句。第三句。第四句。", pieces: 4, delayMs: 400 });
    const controller = new AbortController();
    const deltas: string[] = [];
    const result = run("claude", {
      signal: controller.signal,
      onDelta: (text) => {
        deltas.push(text);
        controller.abort();
      },
    });
    expect(await result).toEqual({ text: "第一句。", usage: null, stopped: true });
    expect(deltas).toEqual(["第一句。"]);
    const [call] = await calls();
    await expect.poll(() => alive(call?.pid ?? 0), { timeout: 5000 }).toBe(false);
  });

  it("A-2 拉起后一直没有输出：结束它，报 ai_error", async () => {
    await script({ hang: true });
    await expect(run("codex", { noOutputMs: 800 })).rejects.toMatchObject({ code: "ai_error", message: "Codex 拉起后 1 秒都没有任何输出，已经结束它" });
    const [call] = await calls();
    await expect.poll(() => alive(call?.pid ?? 0), { timeout: 5000 }).toBe(false);
  });

  it("A-2 出错：工具自己说的原因；退出码不是 0 时带错误输出的最后几行；找不到命令报 command_not_found", async () => {
    await script({ error: "usage limit reached" });
    await expect(run("codex")).rejects.toMatchObject({ code: "ai_error", message: "Codex 出错：usage limit reached" });
    await script({ error: "Not logged in · Please run /login" });
    await expect(run("claude")).rejects.toMatchObject({ code: "ai_error", message: "Claude Code 出错：Not logged in · Please run /login" });
    await script({ error: "no API key", errorCode: "MISSING_CREDENTIAL" });
    await expect(run("dsh")).rejects.toMatchObject({ code: "ai_error", message: expect.stringContaining("还没有配 DeepSeek 的 API key") });
    await script({ text: "", exitCode: 3, stderr: "第一行\n连不上服务" });
    await expect(run("claude")).rejects.toMatchObject({ code: "ai_error", message: "Claude Code 出错了（退出码 3）：第一行\n连不上服务" });
    await script({ text: "" });
    await expect(run("codex")).rejects.toMatchObject({ code: "ai_error", message: "Codex 没有给出回答" });
    command = path.join(dataDir, "没有这个程序.exe");
    await expect(run("claude")).rejects.toMatchObject({ code: "command_not_found", details: { command: "claude" } });
    // 出错了临时目录照样删掉
    expect(await fs.readdir(path.join(dataDir, "tmp"))).toEqual([]);
  });
});

describe("找 AI 工具（A-1）", () => {
  it("A-1 测试用的假工具：三个工具都用它；版本从 --version（dsh 是 -V）的输出里取", async () => {
    expect(await findTool("dsh", command)).toEqual({ path: command, outsidePath: false });
    expect(await findTool("claude", path.join(dataDir, "没有.cmd"))).toBeNull();
    const tools = await findTools(dataDir, command);
    expect(tools.map(({tool,path,version,outsidePath})=>({tool,path,version,outsidePath}))).toEqual([
      { tool: "claude", path: command, version: "1.0.0", outsidePath: false },
      { tool: "codex", path: command, version: "1.0.0", outsidePath: false },
      { tool: "dsh", path: command, version: "0.2.2-rc.5", outsidePath: false },
    ]);
    const five = ["low", "medium", "high", "xhigh", "max"];
    const dsh = ["off", "low", "high", "max"];
    expect(tools.map(tool => tool.models)).toEqual([
      [{id:"claude-opus-5-5", efforts:five}],
      [{id:"gpt-6.3-astra", efforts:five}, {id:"codex-local-test", efforts:["low","xhigh"]}],
      [{id:"deepseek-flash", efforts:dsh}, {id:"deepseek-v4-pro", efforts:dsh}],
    ]);
    expect(await calls()).toEqual([]);
    expect(await fs.readdir(dataDir)).toEqual([]);
  });

  it("A-1 DeepSeek Harness 不在 PATH 里时按安装位置找", () => {
    expect(dshInstallPaths({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "win32")).toEqual([
      path.join("C:\\Users\\me\\AppData\\Local", "Programs", "DeepSeek Harness", "resources", "runtime", "cli", "bin", "dsh.cmd"),
    ]);
    expect(dshInstallPaths({}, "darwin")).toEqual(["/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"]);
  });
});

it("PROJ-05 未核实的版本与未适配的客户端仅允许本机关联", async () => {
  const probe = installationProbe(dataDir,command);
  expect(await probe("claude")).toEqual({ version:"1.0.0", skill:false, readOnlyAgent:false });
  expect(await probe("dsh")).toMatchObject({ skill:false, readOnlyAgent:false });
  expect(await installationProbe(dataDir,scriptFile)("codex")).toMatchObject({ skill:false, readOnlyAgent:false });
});

it("PROJ-05 只匹配隔离项目验证过的客户端和精确版本", () => {
  expect(capabilities("claude","")).toEqual({ version:"版本待核实",skill:false,readOnlyAgent:false });
  expect(capabilities("claude","2.1.353")).toEqual({ version:"2.1.353",skill:true,readOnlyAgent:true });
  expect(capabilities("codex","0.179.0")).toEqual({ version:"0.179.0",skill:true,readOnlyAgent:false });
  expect(capabilities("claude","2.1.353-beta")).toMatchObject({ skill:false,readOnlyAgent:false });
  expect(capabilities("codex","0.180.0").skill).toBe(true);
  expect(capabilities("claude","2.1.358").skill).toBe(true);
  expect(capabilities("codex","2.1.353").skill).toBe(false);
  expect(capabilities("dsh","0.179.0").skill).toBe(false);
});

it("PROJ-05 按客户端核对命令，缺另一端或仅有 PowerShell 脚本时不借用同名命令",async()=>{
  const lookup=vi.spyOn(programs,"resolveProgram");
  try{
    const pattern=path.join(dataDir,"{tool}.cmd");
    const codex=pattern.replace("{tool}","codex");
    await fs.writeFile(codex,"");
    expect(await findTool("codex",pattern)).toEqual({path:codex,outsidePath:false});
    expect(await findTool("claude",pattern)).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockResolvedValueOnce(path.join(dataDir,"codex.ps1"));
    expect(await findTool("codex")).toEqual({path:codex,outsidePath:false});
    lookup.mockResolvedValueOnce(path.join(dataDir,"claude.ps1"));
    expect(await findTool("claude")).toBeNull();
    lookup.mockResolvedValueOnce(codex);
    expect(await findTool("codex")).toEqual({path:codex,outsidePath:false});
    lookup.mockResolvedValueOnce(null);
    expect(await findTool("claude")).toBeNull();
  }finally{lookup.mockRestore();}
});
