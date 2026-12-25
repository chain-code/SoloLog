// 测试用的假 AI 工具（A-1～A-5，docs/architecture.md 12.1 节）：按参数假装是 claude、codex 或 dsh，吐对应格式的事件
// （照 test/fixtures/ai-cli/ 里实测录下的样本）。不联网、不调真工具。
// - 认哪个工具：参数里有 exec 是 codex，有 --profile 是 dsh，别的是 claude；--version 输出 1.0.0 (fake)，-V 输出 dsh 的版本。
// - codex mcp list --json：脚本里的 mcpServers（默认没有）；mcpListError 给了就报错退出。
// - 联网（「测试」以外都是）：claude 的 --tools 是 "WebSearch,WebFetch"；codex 带 -c web_search=live；dsh 的 --patch 里没有关掉 tool-web。
// - 接的知识库（问答时）：claude 的 --mcp-config 文件、dsh 的 --patch 里插进的 MCP 客户端、codex 带 command 的那组
//   -c mcp_servers.<名字>.*，取出 { command, args, env }。
// - 提示词从标准输入读。FAKE_AI_LOG 给了就往里追加一行 JSON：{ tool, web, mcp, mcpResult?, args, prompt, cwd, cwdFiles, pid }。
// - 怎么回：FAKE_AI_SCRIPT 指的 JSON 文件里 replies 的第一条（match 写了就要出现在提示词里）：
//   { text, pieces（claude 拆成几次增量，默认 3）, delayMs（事件之间停多久）, silentMs（先等多久再输出）, hang（一直不输出）,
//     linger（答完了进程不退）, search（先上网搜这个词，按各个工具的格式发开始、结束的事件；codex 联网时总会搜一次）,
//     searchMs（搜多久）, notes（先在知识库里搜这个词）、read（先读这篇，首页是空串）：同样按各个工具的格式发事件,
//     mcpCall（{ name, arguments }：真的拉起接的知识库，列出工具、调这一个，结果记进日志的 mcpResult）,
//     error（工具报错的原因）, errorCode（dsh 的错误码，默认 MISSING_CREDENTIAL）, exitCode, stderr, model }
//   没有脚本、没有对上的：测试工具的提示词回 OK，别的回一句固定的话。
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";

const args = process.argv.slice(2);
// AI-03 探测只返回客户端本身的元数据，绝不走下面的对话分支。
const five = ["low", "medium", "high", "xhigh", "max"];
if (args.includes("--input-format")) {
  const init = JSON.parse(readFileSync(0, "utf8"));
  if (!args.includes("--bare") || !args.includes("--strict-mcp-config") || init.request?.subtype !== "initialize") process.exit(1);
  const models = [{ value: "opus", resolvedModel: "claude-opus-5-5", supportedEffortLevels: five }];
  console.log(JSON.stringify({type:"control_response",response:{request_id:init.request_id,subtype:"success",response:{models}}}));
  process.exit(0);
}
if (args[0] === "debug" && args[1] === "models" && args[2] === "--bundled") {
  const item = (slug, levels) => ({ slug, visibility:"list", supported_reasoning_levels:levels.map(effort=>({effort})) });
  const models = [
    item("gpt-6.3-astra", five),
    item("codex-local-test", ["low","xhigh","ultra","persistent"]),
  ];
  console.log(JSON.stringify({models}));
  process.exit(0);
}
if (args.includes("--dump-config-schema")) {
  const config = {anyOf:[{$ref:"#/$defs/testProvider"}]};
  const provider = {if:{properties:{name:{const:"@deepseek-ai/dsh-llm-deepseek-api-key"}}},then:{properties:{config}}};
  const models = {default:[{id:"deepseek-flash"},{id:"deepseek-v4-pro"}]};
  const levels = ["off","low","high","max"].map(value=>({const:value}));
  const reasoningEffort = {anyOf:[{anyOf:[{anyOf:levels}]}]};
  const testProvider = {anyOf:[{properties:{models,reasoningEffort}}]};
  console.log(JSON.stringify({$defs:{entry:{allOf:[provider]},testProvider}}));
  console.error("dsh: warning: config/skillsUrls/items");
  process.exit(1);
}
const tool = args.includes("exec") ? "codex" : args.includes("--profile") ? "dsh" : "claude";
if (args.includes("--version") || args.includes("-V")) {
  console.log((process.env.FAKE_TOOL==="codex"?process.env.FAKE_CODEX_VERSION:undefined) ?? process.env.FAKE_AI_VERSION ?? (args.includes("-V") ? "0.2.2-rc.5" : "1.0.0 (fake)"));
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "list") {
  const { mcpServers = [], mcpListError } = process.env.FAKE_AI_SCRIPT && existsSync(process.env.FAKE_AI_SCRIPT) ? JSON.parse(readFileSync(process.env.FAKE_AI_SCRIPT, "utf8")) : {};
  if (mcpListError) {
    console.error(mcpListError);
    process.exit(1);
  }
  console.log(JSON.stringify(mcpServers.map((name) => ({ name, enabled: true, transport: { type: "stdio", command: "x", args: [] } })), null, 2));
  process.exit(0);
}

const optionValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dshPatch = () => {
  const file = optionValue("--patch");
  return file && existsSync(file) ? readFileSync(file, "utf8") : "";
};

function webMode() {
  if (tool === "claude") {
    return optionValue("--tools") === "WebSearch,WebFetch";
  }
  if (tool === "codex") {
    return args.includes("web_search=live");
  }
  return !dshPatch().includes("tool-web");
}

/** 接的知识库：{ command, args, env }，没接是 null */
function mcpServer() {
  if (tool === "claude") {
    const file = optionValue("--mcp-config");
    const server = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).mcpServers?.sololog : undefined;
    return server ? { command: server.command, args: server.args, env: server.env } : null;
  }
  if (tool === "dsh") {
    const entries = parseYaml(dshPatch()) ?? [];
    const config = entries.flatMap((entry) => entry.insert ?? []).find((item) => item.name === "@deepseek-ai/dsh-mcp-client")?.config;
    return config ? { command: config.command, args: config.args, env: config.env } : null;
  }
  // codex：带 command 的那个服务（登记的只有 enabled=false），值是 JSON
  const overrides = args.filter((_, index) => args[index - 1] === "-c");
  const name = overrides.map((value) => /^mcp_servers\.([\w-]+)\.command=/.exec(value)?.[1]).find(Boolean);
  if (!name) {
    return null;
  }
  const values = Object.fromEntries(
    overrides.filter((value) => value.startsWith(`mcp_servers.${name}.`)).map((value) => [value.slice(`mcp_servers.${name}.`.length, value.indexOf("=")), JSON.parse(value.slice(value.indexOf("=") + 1))]),
  );
  const env = Object.fromEntries(Object.entries(values).flatMap(([key, value]) => (key.startsWith("env.") ? [[key.slice(4), value]] : [])));
  return { command: values.command, args: values.args, env };
}

/** 真的拉起知识库的 MCP 服务（端到端测试用，看应用给的命令能不能起来）：按行收发 JSON-RPC，初始化、列出工具、调一个 */
async function callMcp(server, call) {
  const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const pending = new Map();
  child.on("error", (error) => [...pending.values()].forEach((settle) => settle({ error: { message: error.message } })));
  let buffer = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => {
    buffer += chunk;
    for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      const message = line ? JSON.parse(line) : null;
      pending.get(message?.id)?.(message);
    }
  });
  let lastId = 0;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++lastId;
      const timer = setTimeout(() => reject(new Error(`MCP 服务没回 ${method}：${stderr}`)), 30_000);
      pending.set(id, (message) => {
        clearTimeout(timer);
        if (message.error) {
          reject(new Error(`${message.error.message}：${stderr}`));
        } else {
          resolve(message.result);
        }
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake-ai", version: "1.0.0" } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const { tools } = await request("tools/list", {});
    const result = await request("tools/call", { name: call.name, arguments: call.arguments ?? {} });
    return { tools: tools.map((item) => item.name), text: (result.content ?? []).map((item) => item.text ?? "").join(""), isError: Boolean(result.isError) };
  } catch (error) {
    return { error: error.message };
  } finally {
    child.stdin.end();
    child.kill();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const prompt = await new Promise((resolve) => {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (text += chunk));
  process.stdin.on("end", () => resolve(text));
});
const web = webMode();
const mcp = mcpServer();

const script = process.env.FAKE_AI_SCRIPT && existsSync(process.env.FAKE_AI_SCRIPT) ? JSON.parse(readFileSync(process.env.FAKE_AI_SCRIPT, "utf8")) : {};
const reply = (script.replies ?? []).find((item) => !item.match || prompt.includes(item.match)) ?? {
  text: prompt.includes("只回复 OK") ? "OK" : "这是假工具的回答。",
};
const mcpResult = reply.mcpCall ? (mcp ? await callMcp(mcp, reply.mcpCall) : { error: "没有接知识库" }) : undefined;

if (process.env.FAKE_AI_LOG) {
  const cwd = process.cwd();
  appendFileSync(process.env.FAKE_AI_LOG, `${JSON.stringify({ tool, web, mcp, ...(tool === "dsh" ? {patch:dshPatch()} : {}), ...(mcpResult ? { mcpResult } : {}), args, prompt, cwd, cwdFiles: readdirSync(cwd), pid: process.pid })}\n`);
}

const delay = reply.delayMs ?? 0;

if (reply.hang) {
  setInterval(() => undefined, 1000);
  await new Promise(() => undefined);
}
if (reply.silentMs) {
  await sleep(reply.silentMs);
}
if (reply.stderr) {
  process.stderr.write(`${reply.stderr}\n`);
}

/** 先调哪些知识库的工具：[工具名, 参数] */
const noteCalls = [...(reply.notes ? [["search_notes", { query: reply.notes }]] : []), ...(typeof reply.read === "string" ? [["read_note", { path: reply.read }]] : [])];

const text = reply.text ?? "";
if (tool === "claude") {
  emit({ type: "system", subtype: "init", model: reply.model ?? "claude-opus-5-5", tools: web ? ["WebFetch", "WebSearch"] : [], mcp_servers: mcp ? [{ name: "sololog", status: "connected" }] : [] });
  const toolUse = async (name, input) => {
    emit({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_fake", name, input }] }, parent_tool_use_id: null });
    await sleep(reply.searchMs ?? 0);
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_fake", content: "结果" }] }, parent_tool_use_id: null });
  };
  for (const [name, input] of noteCalls) {
    await toolUse(`mcp__sololog__${name}`, input);
  }
  if (reply.search) {
    await toolUse("WebSearch", { query: reply.search });
  }
  if (!reply.error) {
    const pieces = Math.max(1, reply.pieces ?? 3);
    const size = Math.ceil(text.length / pieces) || 1;
    for (let start = 0; start < text.length; start += size) {
      await sleep(delay);
      emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(start, start + size) } }, parent_tool_use_id: null });
    }
  }
  await sleep(delay);
  emit({
    type: "result",
    subtype: "success",
    is_error: Boolean(reply.error),
    result: reply.error ?? text,
    usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 5, output_tokens: 30 },
  });
} else if (tool === "codex") {
  emit({ type: "thread.started", thread_id: "fake-thread" });
  emit({ type: "turn.started" });
  for (const [index, [name, input]] of noteCalls.entries()) {
    const item = { id: `item_mcp_${index}`, type: "mcp_tool_call", server: "sololog_app", tool: name, arguments: input, result: null, error: null, status: "in_progress" };
    emit({ type: "item.started", item });
    await sleep(reply.searchMs ?? 0);
    emit({ type: "item.completed", item: { ...item, result: { content: [{ type: "text", text: "结果" }], structured_content: null }, status: "completed" } });
  }
  if (web) {
    // 实测的样子：开始时搜索词还是空的，完了才有
    const query = reply.search ?? "fake";
    emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "我先查一下。" } });
    emit({ type: "item.started", item: { id: "item_1", type: "web_search", query: "", action: { type: "other" } } });
    await sleep(reply.searchMs ?? 0);
    emit({ type: "item.completed", item: { id: "item_1", type: "web_search", query, action: { type: "search", query } } });
  }
  await sleep(delay);
  if (reply.error) {
    emit({ type: "turn.failed", error: { message: reply.error } });
  } else {
    emit({ type: "item.completed", item: { id: "item_2", type: "agent_message", text } });
    emit({ type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 20 } });
  }
} else {
  emit({ type: "session", sessionId: "session-fake", cwd: process.cwd() });
  emit({ type: "status", phase: "turn_start", turn: 1 });
  await sleep(delay);
  const reason = reply.error ? { kind: "error", error: { message: reply.error, code: reply.errorCode ?? "MISSING_CREDENTIAL" } } : { kind: "completed" };
  emit({ type: "status", phase: "step_start", turn: 1, step: 1 });
  const toolCall = async (name, input) => {
    emit({ type: "tool_call", callId: "call_fake", tool: name, input });
    await sleep(reply.searchMs ?? 0);
    emit({ type: "tool_result", callId: "call_fake", status: "completed", result: "结果" });
  };
  for (const [name, input] of noteCalls) {
    await toolCall(`mcp__sololog__${name}`, input);
  }
  if (reply.search) {
    await toolCall("web_search", { queries: [reply.search] });
  }
  if (reply.error) {
    emit({ type: "status", phase: "step_end", turn: 1, step: 1 });
  } else {
    emit({ type: "thinking", text: "想一想。" });
    emit({ type: "text", text });
    emit({ type: "status", phase: "step_end", turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 30, cacheReadTokens: 25, cacheWriteTokens: 0, totalTokens: 155 } });
  }
  emit({ type: "status", phase: "turn_end", turn: 1, reason });
  emit({ type: "final", sessionId: "session-fake", reason, text: reply.error ? "" : text });
}
process.exitCode = reply.exitCode ?? (reply.error ? 1 : 0);
if (reply.linger) {
  setInterval(() => undefined, 1000);
}
