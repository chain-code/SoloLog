import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import type { AiToolEvent } from "../../src/contract/ai.ts";
import * as claude from "../../src/ai/runners/claude.ts";
import * as codex from "../../src/ai/runners/codex.ts";
import * as dsh from "../../src/ai/runners/dsh.ts";
import type { McpServer } from "../../src/ai/runners/notes.ts";

/** 问答时接的知识库（应用自带的 MCP 服务）：路径里带空格、反斜杠、引号，看各家的写法有没有转义好 */
const MCP: McpServer = {
  command: "C:\\Program Files\\SoloLog\\SoloLog.exe",
  args: ["C:\\Program Files\\SoloLog\\resources\\mcp\\sololog-mcp.mjs", "--vault", 'D:\\笔记 "仓库"', "--read-only"],
  env: { ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: "C:\\Users\\me\\AppData\\Roaming\\SoloLog" },
};
const SCRATCH = path.join("tmp", "ai-x");

/** 实测时录下的输出（2026-11-27，这台 Windows，docs/architecture.md 7.1 节）：逐行交给 runner 的解析 */
function replay(parser: (line: string) => AiToolEvent[], sample: string): AiToolEvent[] {
  const text = readFileSync(path.join(import.meta.dirname, "..", "fixtures", "ai-cli", sample), "utf8");
  return text.split("\n").flatMap((line) => parser(line));
}

const ofType = <T extends AiToolEvent["type"]>(events: AiToolEvent[], type: T) => events.filter((event): event is Extract<AiToolEvent, { type: T }> => event.type === type);

describe("A-1 三个工具的参数（docs/architecture.md 7.1 节）", () => {
  it("AI-03 DeepSeek Harness 只固定已核对的模型，不传档位，默认配置保持不动", () => {
    const model = "deepseek-flash";
    const withModel = dsh.files(false, SCRATCH, undefined, { model })["dsh.patch.yml"] ?? "";
    expect(parseYaml(withModel)).toContainEqual({ id: "agent-default-model", config: { provider: "deepseek-official", model } });
    expect(withModel).not.toContain("effort");
    expect(dsh.files(true, SCRATCH)["dsh.patch.yml"]).not.toContain("agent-default-model");
  });

  it("A-1 Claude Code：关掉全部工具、不连别的 MCP、不存会话；联网时只放开 WebSearch、WebFetch", () => {
    expect(claude.args(false, SCRATCH, [])).toEqual([
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--tools",
      "",
      "--strict-mcp-config",
      "--no-session-persistence",
    ]);
    const web = claude.args(true, SCRATCH, []);
    expect(web[web.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(web.slice(-3)).toEqual(["--allowedTools", "WebSearch", "WebFetch"]);
    expect(web).toContain("--strict-mcp-config");
    expect(web).not.toContain("--mcp-config");
    expect(claude.files(true, SCRATCH)).toEqual({});
    expect(claude.versionArgs).toEqual(["--version"]);
  });

  it("A-1 Claude Code 问答时接知识库：MCP 配置写进临时目录的文件，只连它；知识库的只读工具逐个放行", () => {
    const ask = claude.args(true, SCRATCH, [], MCP);
    // --mcp-config 后面能跟好几个文件：紧接着是别的选项
    expect(ask.slice(ask.indexOf("--mcp-config"), ask.indexOf("--mcp-config") + 3)).toEqual(["--mcp-config", path.join(SCRATCH, "mcp.json"), "--strict-mcp-config"]);
    expect(ask.slice(ask.indexOf("--allowedTools") + 1)).toEqual([
      "WebSearch",
      "WebFetch",
      "mcp__sololog__search_notes",
      "mcp__sololog__read_note",
      "mcp__sololog__list_tree",
      "mcp__sololog__read_guide",
    ]);
    const config = JSON.parse(claude.files(true, SCRATCH, MCP)["mcp.json"] ?? "") as unknown;
    expect(config).toEqual({ mcpServers: { sololog: { type: "stdio", command: MCP.command, args: MCP.args, env: MCP.env } } });
  });

  it("A-1 Codex：只读沙箱、不要求 git 仓库、不存会话，提示词走标准输入；工具都关掉，联网时才打开网页搜索；登记的 MCP 服务按名字逐个关掉", () => {
    const ask = codex.args(false, "", ["sololog", "my-server"]);
    expect(ask.slice(0, 6)).toEqual(["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral"]);
    expect(ask.at(-1)).toBe("-");
    const overrides = ask.filter((_, index) => ask[index - 1] === "-c");
    for (const value of ["features.shell_tool=false", "features.unified_exec=false", "features.apps=false", "features.plugins=false", "agents.enabled=false"]) {
      expect(overrides).toContain(value);
    }
    expect(overrides).toContain("mcp_servers.sololog.enabled=false");
    expect(overrides).toContain("mcp_servers.my-server.enabled=false");
    expect(overrides).toContain("web_search=disabled");
    const web = codex.args(true, "", []);
    expect(web).toContain("web_search=live");
    expect(web).not.toContain("web_search=disabled");
    expect(web.join(" ")).not.toContain("mcp_servers");
  });

  it("A-1 Codex 问答时接知识库：值写成 JSON（TOML 认），环境变量逐个写；等它握手完、工具直接给模型；名字避开它登记的（登记的照样关掉）", () => {
    const ask = codex.args(true, "", ["sololog", "sololog_app"], MCP);
    const overrides = ask.filter((_, index) => ask[index - 1] === "-c");
    expect(overrides).toContain("mcp_servers.sololog.enabled=false");
    expect(overrides).toContain("mcp_servers.sololog_app.enabled=false");
    expect(overrides.filter((value) => value.startsWith("mcp_servers.sololog_app2."))).toEqual([
      'mcp_servers.sololog_app2.command="C:\\\\Program Files\\\\SoloLog\\\\SoloLog.exe"',
      `mcp_servers.sololog_app2.args=${JSON.stringify(MCP.args)}`,
      'mcp_servers.sololog_app2.env.ELECTRON_RUN_AS_NODE="1"',
      'mcp_servers.sololog_app2.env.SOLOLOG_DATA_DIR="C:\\\\Users\\\\me\\\\AppData\\\\Roaming\\\\SoloLog"',
      "mcp_servers.sololog_app2.required=true",
      'mcp_servers.sololog_app2.omit_tools_from=["deferred"]',
    ]);
    expect(overrides).toContain("web_search=live");
    // 没登记别的：就叫 sololog_app
    expect(codex.args(true, "", [], MCP).filter((value) => value.endsWith(".required=true"))).toEqual(["mcp_servers.sololog_app.required=true"]);
  });

  it("A-1 Codex 登记的 MCP 服务：从 codex mcp list --json 里取名字；认不出来、名字拼不进参数的不算关得掉", () => {
    expect(codex.listServersArgs).toEqual(["mcp", "list", "--json", "-c", "features.plugins=false"]);
    expect(codex.serverNames('[{"name":"sololog","enabled":true},{"name":"my-server"}]')).toEqual(["sololog", "my-server"]);
    expect(codex.serverNames("[]\n")).toEqual([]);
    for (const bad of ["", "没有登记", "{}", '[{"name":"a.b"}]', '[{"name":"a b"}]', "[{}]", "[null]"]) {
      expect(codex.serverNames(bad), bad).toBeNull();
    }
  });

  it("A-1 DeepSeek Harness：headless、只读、不等审批；--patch 叠的配置关掉所有工具（联网时只留网页的）、不留会话，用它存好的 key", () => {
    expect(dsh.args(false, SCRATCH)).toEqual([
      "--profile",
      "headless",
      "--patch",
      path.join(SCRATCH, "dsh.patch.yml"),
      "--json",
      "--permission-mode",
      "read-only",
      "--approval-policy",
      "never",
      "-",
    ]);
    const plain = dsh.files(false, SCRATCH)["dsh.patch.yml"] ?? "";
    const search = dsh.files(true, SCRATCH)["dsh.patch.yml"] ?? "";
    // 两种都关掉工具、MCP 资源、子代理，不存会话、不上传会话日志、不另起标题；只有联网的留着网页工具
    const off =
      "tool-fs tool-fs-search tool-bash tool-pwsh tool-jobs tool-working-directory mcp-resources tool-skill tool-subagent tool-subagent-fork " +
      "tool-subagent-control agent-team tool-agent-team tool-workflow tool-todo tool-goal " +
      "session-persistence-jsonl session-checkpoint-policy session-projection-cache session-log-deepseek session-title-llm";
    for (const patch of [plain, search]) {
      for (const id of off.split(" ")) {
        expect(patch).toContain(`- id: ${id}\n  disabled: true\n`);
      }
      // headless 默认不读存好的凭据：打开，用户填的 key 才用得上
      expect(patch).toContain("- id: credentials\n  disabled: false\n");
      // 大的工具结果另存的全文放进这次的临时目录
      expect(parseYaml(patch)).toContainEqual({ id: "spill-local", config: { root: path.join(SCRATCH, "spill") } });
      expect(patch).not.toContain("dsh-mcp-client");
    }
    expect(plain).toContain("- id: tool-web\n  disabled: true");
    expect(search).not.toContain("tool-web");
    expect(dsh.versionArgs).toEqual(["-V"]);
  });

  it("A-1 DeepSeek Harness 问答时接知识库：插进一行 MCP 客户端，只连应用的服务，限定启动等多久；路径照原样（YAML 转义好）", () => {
    const patch = dsh.files(true, SCRATCH, MCP)["dsh.patch.yml"] ?? "";
    const entries = parseYaml(patch) as unknown[];
    expect(entries).toContainEqual({
      insert: [
        {
          id: "mcp-sololog",
          name: "@deepseek-ai/dsh-mcp-client",
          config: { serverName: "sololog", transport: "stdio", command: MCP.command, args: MCP.args, env: MCP.env, startupTimeoutMs: 15_000 },
        },
      ],
    });
    // 其余照旧：网页工具留着，别的工具都关
    expect(patch).not.toContain("tool-web");
    expect(patch).toContain("- id: tool-fs\n  disabled: true\n");
    expect(entries).toContainEqual({ id: "spill-local", config: { root: path.join(SCRATCH, "spill") } });
  });
});

describe("A-2 解析工具的流式输出（实测的样本）", () => {
  it("A-2 Claude Code：text_delta 逐字给；result 带全文、用量（输入算上缓存）；init 的模型名带在 done 上", () => {
    const events = replay(claude.parser(), "claude-ok.jsonl");
    expect(ofType(events, "delta").map((event) => event.text)).toEqual(["OK"]);
    expect(ofType(events, "usage")).toEqual([{ type: "usage", usage: { input: 2 + 649 + 2438, output: 4 } }]);
    expect(ofType(events, "done")).toEqual([{ type: "done", text: "OK", model: "claude-opus-5-5" }]);
    expect(ofType(events, "error")).toEqual([]);
  });

  it("A-4 Claude Code 的 AI 搜索：思考、工具参数的增量不算文字；回答里带网址", () => {
    const events = replay(claude.parser(), "claude-search.jsonl");
    const streamed = ofType(events, "delta")
      .map((event) => event.text)
      .join("");
    const [done] = ofType(events, "done");
    expect(done?.text).toBe(streamed);
    expect(done?.text).toContain("[RFC 9293](https://www.rfc-editor.org/rfc/rfc9293)");
    expect(streamed).not.toContain("query");
  });

  it("A-2 Claude Code 出错：result 的 is_error 为真时报它给的原因", () => {
    const parse = claude.parser();
    const events = parse(JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Please run /login" }));
    expect(events).toEqual([{ type: "error", message: "Invalid API key · Please run /login" }]);
    expect(parse("不是 JSON 的一行")).toEqual([]);
  });

  it("A-2 Codex：不逐字给，turn.completed 时交出最后一条 agent_message 和用量；AI 搜索的过程说明不算回答", () => {
    const ok = replay(codex.parser(), "codex-ok.jsonl");
    expect(ok).toEqual([
      { type: "usage", usage: { input: 21297, output: 5 } },
      { type: "done", text: "OK" },
    ]);
    const search = replay(codex.parser(), "codex-search.jsonl");
    expect(ofType(search, "delta")).toEqual([]);
    const [done] = ofType(search, "done");
    expect(done?.text).toContain("[RFC 9293 第 3.5 节](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.5)");
    expect(done?.text).not.toContain("我会查阅");
    expect(codex.parser()(JSON.stringify({ type: "turn.failed", error: { message: "usage limit reached" } }))).toEqual([
      { type: "error", message: "usage limit reached" },
    ]);
  });

  it("A-2 DeepSeek Harness：不逐字给，final 时交出整段回答和用量（每一步的加起来，输入算上缓存）；思考不算回答", () => {
    const events = replay(dsh.parser(), "dsh-ok.jsonl");
    expect(events.map((event) => event.type)).toEqual(["usage", "done"]);
    expect(events[0]).toEqual({ type: "usage", usage: { input: 604 + 3200, output: 435 } });
    const [done] = ofType(events, "done");
    expect(done?.text).toMatch(/^两次握手只能让服务端确认/);
    expect(done?.text).not.toContain("The user asks");
    // 好几步（AI 搜索）：用量加起来，文字按 final 的
    const parse = dsh.parser();
    const step = (input: number, output: number) => JSON.stringify({ type: "status", phase: "step_end", usage: { inputTokens: input, outputTokens: output } });
    expect([step(10, 2), JSON.stringify({ type: "text", text: "我查一下。" }), step(30, 5)].flatMap(parse)).toEqual([]);
    expect(parse(JSON.stringify({ type: "final", reason: { kind: "completed" }, text: "答案" }))).toEqual([
      { type: "usage", usage: { input: 40, output: 7 } },
      { type: "done", text: "答案" },
    ]);
  });

  it("A-1 DeepSeek Harness：缺 API key 时说明原因和去哪里配；别的错误带上它的错误码", () => {
    const [missing] = replay(dsh.parser(), "dsh-nokey.jsonl");
    expect(missing?.type).toBe("error");
    expect(missing?.type === "error" && missing.message).toMatch(/还没有配 DeepSeek 的 API key.*dsh web.*Models 页.*DEEPSEEK_API_KEY/);
    const [account] = replay(dsh.parser(), "dsh-acct.jsonl");
    expect(account?.type === "error" && account.message).toContain("用不了桌面版的账号登录");
    const [adapter] = replay(dsh.parser(), "dsh-cc.jsonl");
    expect(adapter).toEqual({ type: "error", message: 'no adapter registered for provider "claude-code"（NO_ADAPTER）' });
  });

  it("A-2 正在做什么：Claude Code 调 WebSearch 是开始搜索（带搜索词）、WebFetch 是打开网页（带网址），工具的结果回来了回到思考", () => {
    const events = replay(claude.parser(), "claude-search.jsonl");
    expect(ofType(events, "activity").map((event) => event.activity)).toEqual([
      { kind: "search", query: "TCP three-way handshake RFC 9293 RFC 793" },
      { kind: "thinking" },
    ]);
    const parse = claude.parser();
    const call = (name: string, input: Record<string, unknown>, parent: string | null = null) =>
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_x", name, input }] }, parent_tool_use_id: parent });
    expect(parse(call("WebFetch", { url: "https://example.com/a", prompt: "摘要" }))).toEqual([
      { type: "activity", activity: { kind: "open", url: "https://example.com/a" } },
    ]);
    // 子任务里的、别的工具的不算
    expect([call("WebSearch", { query: "x" }, "toolu_parent"), call("Read", { file_path: "a" }), call("mcp__other__search_notes", { query: "x" })].flatMap(parse)).toEqual([]);
  });

  it("A-2 正在做什么：Claude Code 调知识库的工具，搜索带关键词、读文章带路径（首页是空串）、看目录和读约定（K-6）只说在查（2.1.334 实测的样子）", () => {
    const parse = claude.parser();
    const call = (name: string, input: Record<string, unknown>) =>
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "toolu_x", name, input }] }, parent_tool_use_id: null });
    expect(
      [
        call("mcp__sololog__search_notes", { query: " IPFS 私有网络 " }),
        call("mcp__sololog__read_note", { path: "区块链/IPFS/私有网络.md" }),
        call("mcp__sololog__read_note", { path: "" }),
        call("mcp__sololog__list_tree", {}),
        call("mcp__sololog__read_guide", {}),
      ].flatMap(parse),
    ).toEqual([
      { type: "activity", activity: { kind: "notes", query: "IPFS 私有网络" } },
      { type: "activity", activity: { kind: "read", path: "区块链/IPFS/私有网络.md" } },
      { type: "activity", activity: { kind: "read", path: "" } },
      { type: "activity", activity: { kind: "notes" } },
      { type: "activity", activity: { kind: "notes" } },
    ]);
  });

  it("A-2 正在做什么：Codex 的 web_search 开始时还没有搜索词，只说在搜索；完了回到思考", () => {
    const events = replay(codex.parser(), "codex-search.jsonl");
    expect(ofType(events, "activity").map((event) => event.activity)).toEqual([{ kind: "search" }, { kind: "thinking" }]);
  });

  it("A-2 正在做什么：Codex 的 mcp_tool_call 开始时按工具名、参数说在查知识库、读文章，完了回到思考（0.172.0 录到的样子）", () => {
    const item = (status: string, tool: string, args: Record<string, unknown>) =>
      JSON.stringify({
        type: status === "in_progress" ? "item.started" : "item.completed",
        item: { id: "item_1", type: "mcp_tool_call", server: "sololog_app", tool, arguments: args, result: null, error: null, status },
      });
    expect(
      [item("in_progress", "search_notes", { query: "IPFS" }), item("completed", "search_notes", { query: "IPFS" }), item("in_progress", "read_note", { path: "" }), item("in_progress", "other", {})].flatMap(
        codex.parser(),
      ),
    ).toEqual([
      { type: "activity", activity: { kind: "notes", query: "IPFS" } },
      { type: "activity", activity: { kind: "thinking" } },
      { type: "activity", activity: { kind: "read", path: "" } },
    ]);
  });

  it("A-2 正在做什么：DeepSeek Harness 的 tool_call 调知识库（工具名带 mcp__sololog__）、web_search（几个搜索词连起来）、web_fetch，tool_result 回到思考（2026-12-02 录到的样子）", () => {
    const lines = [
      { type: "tool_call", callId: "toolu_fake_1", tool: "mcp__sololog__search_notes", input: { query: "IPFS" } },
      { type: "tool_result", callId: "toolu_fake_1", status: "completed", result: "找到 5 篇（按相关度排）：…" },
      { type: "tool_call", callId: "c1", tool: "mcp__sololog__read_note", input: { path: "区块链/IPFS/私有网络.md" } },
      { type: "tool_call", callId: "c2", tool: "web_search", input: { queries: ["IPFS 2026", "Shipyard"] } },
      { type: "tool_call", callId: "c3", tool: "web_fetch", input: { url: "https://example.com/b" } },
      { type: "tool_call", callId: "c4", tool: "todo", input: {} },
      { type: "tool_call", callId: "c5", tool: "mcp__other__read_note", input: { path: "x" } },
    ];
    expect(lines.map((line) => JSON.stringify(line)).flatMap(dsh.parser())).toEqual([
      { type: "activity", activity: { kind: "notes", query: "IPFS" } },
      { type: "activity", activity: { kind: "thinking" } },
      { type: "activity", activity: { kind: "read", path: "区块链/IPFS/私有网络.md" } },
      { type: "activity", activity: { kind: "search", query: "IPFS 2026、Shipyard" } },
      { type: "activity", activity: { kind: "open", url: "https://example.com/b" } },
    ]);
  });
});
