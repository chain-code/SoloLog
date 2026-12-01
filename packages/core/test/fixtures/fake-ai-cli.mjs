// 测试用的假 AI 工具（A-1～A-5，docs/architecture.md 12.1 节）：按参数假装是 claude、codex 或 dsh，吐对应格式的事件
// （照 test/fixtures/ai-cli/ 里实测录下的样本）。不联网、不调真工具。
// - 认哪个工具：参数里有 exec 是 codex，有 --profile 是 dsh，别的是 claude；--version 输出 1.0.0 (fake)，-V 输出 dsh 的版本。
// - codex mcp list --json：脚本里的 mcpServers（默认没有）；mcpListError 给了就报错退出。
// - AI 搜索：claude 的 --tools 是 "WebSearch,WebFetch"；codex 带 -c web_search=live；dsh 的 --patch 里没有关掉 tool-web。
// - 提示词从标准输入读。FAKE_AI_LOG 给了就往里追加一行 JSON：{ tool, search, args, prompt, cwd, cwdFiles, pid }。
// - 怎么回：FAKE_AI_SCRIPT 指的 JSON 文件里 replies 的第一条（match 写了就要出现在提示词里）：
//   { text, pieces（claude 拆成几次增量，默认 3）, delayMs（事件之间停多久）, silentMs（先等多久再输出）, hang（一直不输出）,
//     linger（答完了进程不退）,
//     error（工具报错的原因）, errorCode（dsh 的错误码，默认 MISSING_CREDENTIAL）, exitCode, stderr, model }
//   没有脚本、没有对上的：测试工具的提示词回 OK；提示词里有片段 [1] 时回一句引用 [1] 的话，否则说没有相关内容。
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const tool = args.includes("exec") ? "codex" : args.includes("--profile") ? "dsh" : "claude";
if (args.includes("--version") || args.includes("-V")) {
  console.log(args.includes("-V") ? "0.2.2-rc.5" : "1.0.0 (fake)");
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

function searchMode() {
  if (tool === "claude") {
    return args[args.indexOf("--tools") + 1] === "WebSearch,WebFetch";
  }
  if (tool === "codex") {
    return args.includes("web_search=live");
  }
  const patch = args[args.indexOf("--patch") + 1];
  return !(patch && existsSync(patch) && readFileSync(patch, "utf8").includes("tool-web"));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);

const prompt = await new Promise((resolve) => {
  let text = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (text += chunk));
  process.stdin.on("end", () => resolve(text));
});
const search = searchMode();

if (process.env.FAKE_AI_LOG) {
  const cwd = process.cwd();
  appendFileSync(process.env.FAKE_AI_LOG, `${JSON.stringify({ tool, search, args, prompt, cwd, cwdFiles: readdirSync(cwd), pid: process.pid })}\n`);
}

const script = process.env.FAKE_AI_SCRIPT && existsSync(process.env.FAKE_AI_SCRIPT) ? JSON.parse(readFileSync(process.env.FAKE_AI_SCRIPT, "utf8")) : {};
const reply = (script.replies ?? []).find((item) => !item.match || prompt.includes(item.match)) ?? {
  text: prompt.includes("只回复 OK") ? "OK" : prompt.includes("\n[1] ") ? "根据知识库，这是相关的内容[1]。" : "知识库里没有相关内容。",
};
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

const text = reply.text ?? "";
if (tool === "claude") {
  emit({ type: "system", subtype: "init", model: reply.model ?? "claude-opus-5-5", tools: search ? ["WebFetch", "WebSearch"] : [], mcp_servers: [] });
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
  if (search) {
    emit({ type: "item.completed", item: { id: "item_0", type: "agent_message", text: "我先查一下。" } });
    emit({ type: "item.completed", item: { id: "item_1", type: "web_search", query: "fake" } });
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
