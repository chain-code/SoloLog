import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AiToolEvent } from "../../src/contract/ai.ts";
import * as claude from "../../src/ai/runners/claude.ts";
import * as codex from "../../src/ai/runners/codex.ts";
import * as dsh from "../../src/ai/runners/dsh.ts";

/** 实测时录下的输出（2026-11-27，这台 Windows，docs/architecture.md 7.1 节）：逐行交给 runner 的解析 */
function replay(parser: (line: string) => AiToolEvent[], sample: string): AiToolEvent[] {
  const text = readFileSync(path.join(import.meta.dirname, "..", "fixtures", "ai-cli", sample), "utf8");
  return text.split("\n").flatMap((line) => parser(line));
}

const ofType = <T extends AiToolEvent["type"]>(events: AiToolEvent[], type: T) => events.filter((event): event is Extract<AiToolEvent, { type: T }> => event.type === type);

describe("A-1 三个工具的参数（docs/architecture.md 7.1 节）", () => {
  it("A-1 Claude Code：关掉全部工具、不连 MCP、不存会话；联网时只放开 WebSearch、WebFetch", () => {
    expect(claude.args(false)).toEqual([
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
    const web = claude.args(true);
    expect(web[web.indexOf("--tools") + 1]).toBe("WebSearch,WebFetch");
    expect(web.slice(-3)).toEqual(["--allowedTools", "WebSearch", "WebFetch"]);
    expect(web).toContain("--strict-mcp-config");
    expect(claude.versionArgs).toEqual(["--version"]);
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

  it("A-1 Codex 登记的 MCP 服务：从 codex mcp list --json 里取名字；认不出来、名字拼不进参数的不算关得掉", () => {
    expect(codex.listServersArgs).toEqual(["mcp", "list", "--json", "-c", "features.plugins=false"]);
    expect(codex.serverNames('[{"name":"sololog","enabled":true},{"name":"my-server"}]')).toEqual(["sololog", "my-server"]);
    expect(codex.serverNames("[]\n")).toEqual([]);
    for (const bad of ["", "没有登记", "{}", '[{"name":"a.b"}]', '[{"name":"a b"}]', "[{}]", "[null]"]) {
      expect(codex.serverNames(bad), bad).toBeNull();
    }
  });

  it("A-1 DeepSeek Harness：headless、只读、不等审批；--patch 叠的配置关掉所有工具（联网时只留网页的）、不留会话，用它存好的 key", () => {
    const scratch = path.join("tmp", "ai-x");
    expect(dsh.args(false, scratch)).toEqual([
      "--profile",
      "headless",
      "--patch",
      path.join(scratch, "dsh.patch.yml"),
      "--json",
      "--permission-mode",
      "read-only",
      "--approval-policy",
      "never",
      "-",
    ]);
    const plain = dsh.files(false)["dsh.patch.yml"] ?? "";
    const search = dsh.files(true)["dsh.patch.yml"] ?? "";
    // 两种都关掉工具、MCP、子代理，不存会话、不上传会话日志、不另起标题；只有联网的留着网页工具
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
    }
    expect(plain).toContain("- id: tool-web\n  disabled: true");
    expect(search).not.toContain("tool-web");
    expect(dsh.versionArgs).toEqual(["-V"]);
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
});
