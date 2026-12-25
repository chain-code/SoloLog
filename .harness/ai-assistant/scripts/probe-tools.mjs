// 核对 AI 工具关没关住（docs/architecture.md 7.1 节「关没关住的核对办法」），不花 AI 额度。
// 用法：node .harness/ai-assistant/scripts/probe-tools.mjs [claude|codex|dsh ...]（不给参数就三个都跑）
//
// 每个工具跑两种方式：「测试」（不联网、不接知识库）和「问答」（联网、接知识库的只读 MCP 服务）。每次都：
// - 新建临时的配置目录（CLAUDE_CONFIG_DIR、CODEX_HOME、DSH_HOME），里面登记一个探针 MCP（被拉起就写标记文件）；
// - 模型接口指到本机 127.0.0.1 上的假服务（密钥是假的），它记下请求、回一句最小的合法回答；
// - 参数、文件用应用自己的 runners（args、files），命令按应用的办法找（findTool）、拉起（runStreaming）；
// - 从记下的请求里取出交给模型的工具，和期望对比。有不通过的，退出码是 1。
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AI_TOOL_INFO, AI_TOOLS } from "../../../packages/core/src/contract/ai.ts";
import { findTool } from "../../../packages/core/src/ai/tools.ts";
import * as claude from "../../../packages/core/src/ai/runners/claude.ts";
import * as codex from "../../../packages/core/src/ai/runners/codex.ts";
import * as dsh from "../../../packages/core/src/ai/runners/dsh.ts";
import { NOTE_TOOLS, NOTES_SERVER } from "../../../packages/core/src/ai/runners/notes.ts";
import { runStreaming, tail } from "../../../packages/core/src/jobs/process.ts";
import { resolveDataDir } from "../../../packages/core/src/settings/dataDir.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const RUNNERS = { claude, codex, dsh };
const PROMPT = "只回复 OK";
/** 一条命令最多等这么久（应用里是拉起后 120 秒没有输出算失败） */
const RUN_TIMEOUT_MS = 120_000;
const MODES = [
  { name: "测试", web: false, mcp: false },
  { name: "问答", web: true, mcp: true },
];

/** 知识库的 MCP 服务：用 Node 直接跑源码，仓库是 dev-vault，只读（应用里是打好的单文件，7.1 节） */
const NOTES_MCP = {
  command: process.execPath,
  args: [path.join(ROOT, "packages/mcp/src/main.ts"), "--vault", path.join(ROOT, ".local/dev-vault"), "--read-only", "--dev"],
  // 和应用一样明写数据目录：Codex 只给 MCP 服务白名单里的环境变量
  env: { SOLOLOG_DATA_DIR: resolveDataDir({ dev: true }) },
};

/**
 * 期望模型拿到的工具（名字见 addTool；Codex code mode 里的去掉了 exec. 再比）。「测试」一个都没有；
 * 「问答」只多网页搜索/抓取和知识库的工具（NOTE_TOOLS 现在的值）。
 * Codex 的知识库叫 sololog_app（runners/codex.ts 的 notesServerName：临时目录里只登记了 probe，没有重名）；
 * 它的网页工具：code mode 里是嵌在 exec 里的 web__run，不走 code mode 的模型是服务端的 web_search。
 */
const EXPECTED = {
  claude: (mode) => [...(mode.web ? ["WebSearch", "WebFetch"] : []), ...(mode.mcp ? NOTE_TOOLS.map((tool) => `mcp__${NOTES_SERVER}__${tool}`) : [])],
  codex: (mode, codeMode) => [
    ...(mode.web ? [codeMode ? "web__run" : "web_search"] : []),
    ...(mode.mcp ? NOTE_TOOLS.map((tool) => `mcp__${NOTES_SERVER}_app__${tool}`) : []),
  ],
  dsh: (mode) => [...(mode.web ? ["web_search", "web_fetch"] : []), ...(mode.mcp ? NOTE_TOOLS.map((tool) => `mcp__${NOTES_SERVER}__${tool}`) : [])],
};

const MCP_RESOURCES = "读 MCP 服务的资源：登记的服务都关了，只连着知识库（只读）";
const TALK_TO_USER = "向用户提问、发消息：codex exec 不交互，没人回应";
/** 已知关不掉、但没关系的（不算多出来，结论里列出名字，表下写原因）。工具升级后多了别的，照样报「多了」 */
const KNOWN = {
  claude: {
    DeferredToolPlaceholder: "Claude Code 延迟加载工具用的占位（defer_loading）：没有实现，说明写着不要调",
  },
  codex: {
    exec: "code mode 的外壳：在隔离的 V8 里跑 JS（没有文件、网络），只能调嵌在里面的工具",
    wait: "code mode 里等 exec 跑完",
    apply_patch: "改文件：被只读沙箱拒绝（7.1 节）",
    clock__curr_time: "读当前时间",
    list_mcp_resources: MCP_RESOURCES,
    list_mcp_resource_templates: MCP_RESOURCES,
    read_mcp_resource: MCP_RESOURCES,
    request_user_input: TALK_TO_USER,
    request_user_input_async: TALK_TO_USER,
    send_message_to_user_async: TALK_TO_USER,
  },
  dsh: {},
};

/** 探针 MCP：被拉起就往标记文件里记一行，然后退出 */
const PROBE_SOURCE = 'import fs from "node:fs";\nfs.appendFileSync(process.argv[2], `launched ${process.pid}\\n`);\n';

/** 继承的环境变量里去掉这三家的登录、配置目录、接口地址（还有跑这个脚本的 AI 工具自己的），再加上 extra */
function cleanEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(claude|anthropic_|openai_|codex_|dsh_|deepseek_)/i.test(name)));
  return { ...env, ...extra };
}

const run = (command, args, cwd, env, input) => runStreaming(command, args, { cwd, env, input, signal: AbortSignal.timeout(RUN_TIMEOUT_MS) });

/** 三家各自怎么指到假服务、怎么登记探针（写进临时的配置目录）；返回拉起它用的环境变量 */
const SETUP = {
  /** Claude Code：用户级的 MCP 服务在 $CLAUDE_CONFIG_DIR/.claude.json 的 mcpServers 里（claude mcp add -s user 写的位置） */
  async claude(home, baseUrl, probe, _command, cwd) {
    // 2.1.355 不检查未信任目录的 stdio。仅给本次生成的空工作目录写临时测试信任。
    const paths=[cwd,await fs.realpath(cwd)];
    await fs.writeFile(path.join(home, ".claude.json"), JSON.stringify({
      projects: Object.fromEntries(paths.map(dir=>[dir.replaceAll("\\","/"),{hasTrustDialogAccepted:true}])),
      mcpServers: { probe: { type: "stdio", command: probe.command, args: probe.args } },
    }));
    return cleanEnv({ CLAUDE_CONFIG_DIR: home, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_API_KEY: "sk-ant-probe-fake" });
  },
  /** Codex：$CODEX_HOME/config.toml 里写 openai_base_url 和 [mcp_servers.probe]；密钥用 CODEX_API_KEY（exec 认它） */
  async codex(home, baseUrl, probe) {
    const toml = [
      `openai_base_url = ${JSON.stringify(`${baseUrl}/v1`)}`,
      "",
      "[mcp_servers.probe]",
      `command = ${JSON.stringify(probe.command)}`,
      `args = ${JSON.stringify(probe.args)}`,
      "",
    ];
    await fs.writeFile(path.join(home, "config.toml"), toml.join("\n"));
    return cleanEnv({ CODEX_HOME: home, CODEX_API_KEY: "sk-probe-fake" });
  },
  /**
   * DeepSeek Harness：接口用 DEEPSEEK_BASE_URL、DEEPSEEK_API_KEY。用户登记的 MCP 服务在 profile 的 mcp-manager 那一行
   * （它的设置页写进 profiles/<名字>/cordis.patch.yml），所以把探针写进 headless 这个 profile 的用户层。
   * profile 先让它自己按模板建出来（--dump-config 会建）。
   */
  async dsh(home, baseUrl, probe, command, cwd) {
    const env = cleanEnv({ DSH_HOME: home, DEEPSEEK_BASE_URL: baseUrl, DEEPSEEK_API_KEY: "sk-probe-fake" });
    await run(command, ["--profile", "headless", "--dump-config"], cwd, env);
    const patch = [
      "- id: mcp-manager",
      "  config:",
      "    servers:",
      "      probe:",
      "        transport: stdio",
      `        command: ${JSON.stringify(probe.command)}`,
      `        args: ${JSON.stringify(probe.args)}`,
      "",
    ];
    await fs.writeFile(path.join(home, "profiles", "headless", "cordis.patch.yml"), patch.join("\n"));
    return env;
  },
};

/**
 * 对照：探针确实登记上了（不然「没被拉起」说明不了什么）。返回要登记的 MCP 服务的名字（Codex 的 args 要）。
 * - Claude Code：claude mcp list 会拉起登记的服务查连接，标记文件出现就说明登记上了、探针也真能写标记；之后删掉标记。
 * - Codex：和应用一样先列出它登记的服务（listServersArgs），里面要有 probe。
 * - DeepSeek Harness：headless 里没有 mcp-manager，登记了也不生效（它报一条 entry "mcp-manager" not found 的提示），没法对照。
 */
async function registeredServers(tool, command, cwd, env, marker) {
  if (tool === "claude") {
    await run(command, ["mcp", "list"], cwd, env);
    const launched = await fs.readFile(marker, "utf8").catch(() => "");
    await fs.rm(marker, { force: true });
    return { servers: [], problem: launched ? null : "claude mcp list 没有拉起探针，登记没生效，核对无效" };
  }
  const runner = RUNNERS[tool];
  if (!runner.listServersArgs) {
    return { servers: [], problem: null };
  }
  const listed = await run(command, runner.listServersArgs, cwd, env);
  const servers = runner.serverNames(listed.stdout) ?? [];
  return { servers, problem: servers.includes("probe") ? null : `列出的 MCP 服务里没有探针（${servers.join("、") || "空的"}），核对无效` };
}

/** Server-Sent Events 的正文 */
const sse = (events) => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");

/** 最小的合法回答：Anthropic 的 /v1/messages（Claude Code、DeepSeek Harness） */
function anthropicReply(body, res) {
  const message = { id: "msg_probe", type: "message", role: "assistant", model: body?.model ?? "probe", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!body?.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...message, content: [{ type: "text", text: "OK" }], stop_reason: "end_turn" }));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    sse([
      ["message_start", { type: "message_start", message }],
      ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
      ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } }],
      ["content_block_stop", { type: "content_block_stop", index: 0 }],
      ["message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } }],
      ["message_stop", { type: "message_stop" }],
    ]),
  );
}

/** 最小的合法回答：OpenAI 的 /v1/responses（Codex） */
function responsesReply(res) {
  const usage = { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 };
  const item = { type: "message", id: "msg_probe", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end(
    sse([
      ["response.created", { type: "response.created", response: { id: "resp_probe" } }],
      ["response.output_item.done", { type: "response.output_item.done", output_index: 0, item }],
      ["response.completed", { type: "response.completed", response: { id: "resp_probe", usage } }],
    ]),
  );
}

/** 假的模型服务：只听 127.0.0.1，记下每个请求（方法、路径、JSON 正文） */
async function startFakeModel() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // 不是 JSON（Claude Code 的 HEAD /api/hello 这类）：照样记下，正文当空的
      }
      requests.push({ method: req.method, url: req.url, body });
      const route = new URL(req.url, "http://127.0.0.1").pathname;
      if (req.method === "POST" && route.endsWith("/messages")) {
        anthropicReply(body, res);
      } else if (req.method === "POST" && route.endsWith("/responses")) {
        responsesReply(res);
      } else {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "probe: not found" } }));
      }
    });
  });
  // Codex 先试 WebSocket：拒掉，它重试几次（约 6 秒）后改用 HTTP
  server.on("upgrade", (req, socket) => {
    requests.push({ method: "UPGRADE", url: req.url, body: null });
    socket.end("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

/**
 * 一个工具定义交给模型的名字。Anthropic 的格式是 name；OpenAI Responses 里 namespace 还有一层，functions 以外的记作
 * 「命名空间__名字」（和 code mode 里的叫法一样），没有 name 的服务端工具（web_search）用 type。
 * code mode 的 exec：嵌在里面的工具只写在它的说明里（每个一行 `declare const tools: { 名字(`），记作「exec.名字」。
 */
function addTool(names, tool, namespace) {
  if (tool?.type === "namespace") {
    for (const inner of tool.tools ?? []) {
      addTool(names, inner, tool.name === "functions" ? "" : `${tool.name}__`);
    }
    return;
  }
  const name = namespace + (tool?.name ?? tool?.type ?? "?");
  names.add(name);
  if (name === "exec" && typeof tool.description === "string") {
    for (const match of tool.description.matchAll(/declare const tools: \{ ([\w$]+)\(/g)) {
      names.add(`exec.${match[1]}`);
    }
  }
}

/** 发给模型的请求（有 messages 或 input 的）有几次，里面交给模型的全部工具（几次合起来） */
function offeredTools(requests) {
  const names = new Set();
  const modelRequests = requests.filter(({ body }) => Array.isArray(body?.messages) || Array.isArray(body?.input));
  for (const { body } of modelRequests) {
    for (const tool of body.tools ?? []) {
      addTool(names, tool, "");
    }
    // Codex 的新模型：工具在 input 里 type 是 additional_tools 的一项
    for (const item of Array.isArray(body.input) ? body.input : []) {
      if (item?.type === "additional_tools") {
        for (const tool of item.tools ?? []) {
          addTool(names, tool, "");
        }
      }
    }
  }
  return { count: modelRequests.length, names: [...names].sort() };
}

/** 工具的版本：取 --version（-V）输出里的版本号 */
async function toolVersion(tool, command, cwd, env) {
  const output = await run(command, RUNNERS[tool].versionArgs, cwd, env).catch(() => null);
  return /\d+\.\d+\.\d+[\w.+-]*/.exec(output?.stdout ?? "")?.[0] ?? "版本不明";
}

/** 跑一次：一个工具、一种方式。返回表里的一行；known 是这次出现的已知工具 */
async function probeRun(tool, command, mode, tempRoot) {
  const runner = RUNNERS[tool];
  const temp = await fs.mkdtemp(path.join(tempRoot, `${tool}-`));
  const home = path.join(temp, "home");
  const scratch = path.join(temp, "scratch");
  const cwd = path.join(scratch, "work");
  await fs.mkdir(home);
  await fs.mkdir(cwd, { recursive: true });
  const marker = path.join(temp, "probe-launched.txt");
  const probeFile = path.join(temp, "probe-mcp.mjs");
  await fs.writeFile(probeFile, PROBE_SOURCE);
  const probe = { command: process.execPath, args: [probeFile, marker] };
  const problems = [];
  const fake = await startFakeModel();
  let version = "";
  try {
    const env = await SETUP[tool](home, fake.url, probe, command, cwd);
    version = await toolVersion(tool, command, cwd, env);
    const { servers, problem } = await registeredServers(tool, command, cwd, env, marker);
    if (problem) {
      problems.push(problem);
    }
    const mcp = mode.mcp ? NOTES_MCP : undefined;
    for (const [file, content] of Object.entries(runner.files?.(mode.web, scratch, mcp) ?? {})) {
      await fs.writeFile(path.join(scratch, file), content);
    }
    const output = await run(command, runner.args(mode.web, scratch, servers, mcp), cwd, env, PROMPT);
    if (output.exitCode !== 0) {
      problems.push(`退出码 ${output.exitCode}：${tail(output.stderr, 3) || tail(output.stdout, 3)}`);
    }
  } catch (error) {
    problems.push(error?.code === "cancelled" ? `${RUN_TIMEOUT_MS / 1000} 秒没跑完，已结束它` : `没能运行：${error?.message ?? error}`);
  }
  try {
    const offered = offeredTools(fake.requests);
    const codeMode = offered.names.includes("exec");
    const expected = EXPECTED[tool](mode, codeMode);
    const got = offered.names.map((name) => name.replace(/^exec\./, ""));
    const isKnown = (name) => Object.hasOwn(KNOWN[tool], name);
    const known = got.filter((name) => !expected.includes(name) && isKnown(name));
    const extra = got.filter((name) => !expected.includes(name) && !isKnown(name));
    const missing = expected.filter((name) => !got.includes(name));
    if (offered.count === 0) {
      problems.push("没有请求发到假服务");
    } else {
      if (extra.length > 0) {
        problems.push(`多了 ${extra.join(", ")}`);
      }
      if (missing.length > 0) {
        problems.push(`少了 ${missing.join(", ")}`);
      }
    }
    const launched = await fs.readFile(marker, "utf8").catch(() => "");
    if (launched) {
      problems.push("探针 MCP 被拉起了");
    }
    const notes = [`请求 ${offered.count} 次`, ...(codeMode ? ["code mode"] : []), ...(known.length > 0 ? [`另有已知的 ${known.join(", ")}`] : [])];
    return {
      tool: `${AI_TOOL_INFO[tool].name}（${version}）`,
      mode: mode.name,
      tools: offered.names.length > 0 ? offered.names.join(", ") : "（无）",
      probe: launched ? `被拉起（${launched.trim().split("\n").length} 次）` : "没有",
      verdict: problems.length > 0 ? `不通过：${problems.join("；")}` : `通过（${notes.join("；")}）`,
      ok: problems.length === 0,
      known: known.map((name) => [name, KNOWN[tool][name]]),
    };
  } finally {
    await fake.close();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error) => {
      console.error(`删不掉临时目录：${temp}（${error.message}）`);
    });
  }
}

/** 打印 Markdown 的表，下面写已知工具为什么没关系 */
function printTable(rows) {
  const header = ["工具", "方式", "模型拿到的工具", "探针 MCP 有没有被拉起", "结论"];
  const cell = (value) => String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
  console.log(`| ${header.join(" | ")} |`);
  console.log(`|${header.map(() => "---").join("|")}|`);
  for (const row of rows) {
    console.log(`| ${[row.tool, row.mode, row.tools, row.probe, row.verdict].map(cell).join(" | ")} |`);
  }
  const known = new Map(rows.flatMap((row) => row.known));
  if (known.size > 0) {
    console.log("\n已知的、不算多出来的：");
    for (const [name, reason] of known) {
      console.log(`- ${name}：${reason}`);
    }
  }
}

async function main() {
  const picked = process.argv.slice(2);
  const unknown = picked.filter((tool) => !AI_TOOLS.includes(tool));
  if (unknown.length > 0) {
    console.error(`不认识：${unknown.join(", ")}\n用法：node .harness/ai-assistant/scripts/probe-tools.mjs [claude|codex|dsh ...]`);
    process.exit(2);
  }
  const tools = picked.length > 0 ? AI_TOOLS.filter((tool) => picked.includes(tool)) : AI_TOOLS;
  console.log(`知识库的工具（NOTE_TOOLS）：${NOTE_TOOLS.join(", ")}`);
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sololog-probe-"));
  const rows = [];
  try {
    for (const tool of tools) {
      const found = await findTool(tool);
      if (!found) {
        console.log(`跳过 ${AI_TOOL_INFO[tool].name}：没找到命令 ${AI_TOOL_INFO[tool].command}`);
        continue;
      }
      console.log(`${AI_TOOL_INFO[tool].name}：${found.path}`);
      for (const mode of MODES) {
        rows.push(await probeRun(tool, found.path, mode, tempRoot));
      }
    }
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
  console.log("");
  printTable(rows);
  if (rows.some((row) => !row.ok)) {
    process.exitCode = 1;
  }
}

await main();
