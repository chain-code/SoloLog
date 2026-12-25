import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const FAKE_AI_CLI = path.resolve(import.meta.dirname, "../../core/test/fixtures/fake-ai-cli.mjs");

/** 假工具被拉起的一次（fake-ai-cli.mjs 记下的） */
export interface FakeAiCall {
  tool: "claude" | "codex" | "dsh";
  /** 放开了联网（「测试」以外都是，A-1） */
  web: boolean;
  /** 接的知识库（问答时，应用自带的 MCP 服务）：命令、参数、环境变量；没接是 null */
  mcp: { command: string; args: string[]; env: Record<string, string> } | null;
  /** 回答脚本里给了 mcpCall 时：真的拉起它、列出的工具和调用的结果，或者出错的原因 */
  mcpResult?: { tools?: string[]; text?: string; isError?: boolean; error?: string };
  args: string[];
  prompt: string;
}

export interface FakeAiTool {
  /** 临时目录（测试结束时删掉） */
  dir: string;
  /** 启动应用时加上的环境变量：三个工具都指到假工具（SOLOLOG_AI_TOOL_PATH，只有没打包时认），它的脚本和记录 */
  env: Record<string, string>;
  /** 假工具接下来怎么回（fake-ai-cli.mjs 开头写的 replies 的格式） */
  script(...replies: Array<Record<string, unknown>>): void;
  /** 到现在为止被拉起了哪几次 */
  calls(): FakeAiCall[];
}

/**
 * 端到端测试用的假 AI 工具（docs/architecture.md 12.1 节）：临时目录里一个可执行文件（Windows 上是 .cmd）转给 core 的
 * fake-ai-cli.mjs，按参数假装是 claude、codex 或 dsh。不调真工具。
 */
export function makeFakeAiTool(separate=false): FakeAiTool {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-ai-"));
  const scriptFile = path.join(dir, "script.json");
  const logFile = path.join(dir, "calls.jsonl");
  let shim: string;
  if (process.platform === "win32") {
    shim = path.join(dir, "fake-ai.cmd");
    writeFileSync(shim, `@"${process.execPath}" "${FAKE_AI_CLI}" %*\r\n`);
  } else {
    shim = path.join(dir, "fake-ai");
    writeFileSync(shim, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_AI_CLI}" "$@"\n`, { mode: 0o755 });
  }
  // 与真实安装探测保持相同参数。每个客户端使用独立的隔离命令。
  const pattern=shim.replace("fake-ai","fake-{tool}");
  if(separate)for(const tool of ["codex","claude","dsh"]){
    const prelude=process.platform==="win32" ? `@set "FAKE_TOOL=${tool}"\r\n` : `#!/bin/sh\nexport FAKE_TOOL=${tool}\n`;
    writeFileSync(pattern.replace("{tool}",tool),prelude+readFileSync(shim,"utf8"),{mode:0o755});
  }
  return {
    dir,
    env: { SOLOLOG_AI_TOOL_PATH: separate?pattern:shim, FAKE_AI_SCRIPT: scriptFile, FAKE_AI_LOG: logFile },
    script: (...replies) => writeFileSync(scriptFile, JSON.stringify({ replies })),
    calls: () => {
      try {
        return readFileSync(logFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeAiCall);
      } catch {
        return [];
      }
    },
  };
}
