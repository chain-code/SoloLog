import { promises as fs } from "node:fs";
import path from "node:path";
import { aiEffort, aiModelId, type AiModel, type AiTool } from "../contract/ai.ts";
import { commandEnv, runStreaming } from "../jobs/process.ts";
import * as claude from "./runners/claude.ts";
import * as codex from "./runners/codex.ts";
import * as dsh from "./runners/dsh.ts";

/** AI-03 只发初始化控制帧，不发用户消息。其余两个客户端只读随程序安装的元数据。 */
const probes = {
  claude: {
    args: ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--bare", "--strict-mcp-config", "--no-session-persistence", "--tools", ""],
    input: JSON.stringify({ type: "control_request", request_id: "1", request: { subtype: "initialize" } }) + "\n",
    models: claude.models,
  },
  codex: { args: ["debug", "models", "--bundled"], models: codex.models },
  dsh: { args: ["--profile", "headless", "--dump-config-schema"], models: dsh.models },
};

function uniqueModels(rows: AiModel[]): AiModel[] {
  const models = new Map<string, AiModel>();
  for (const { id, efforts } of rows) {
    if (models.has(id) || !aiModelId.safeParse(id).success) continue;
    const levels = efforts.filter(level => aiEffort.safeParse(level).success);
    models.set(id, {id, efforts: [...new Set(levels)]});
  }
  return [...models.values()];
}

/** 三个客户端在首次使用时都可能初始化配置，只允许写入各自的临时目录。 */
export async function probeModels(tool: AiTool, command: string, root: string, signal: AbortSignal): Promise<AiModel[] | null> {
  const cwd = await fs.mkdtemp(path.join(root, "ai-models-"));
  const probe = probes[tool];
  try {
    const env = commandEnv({
      CLAUDE_CONFIG_DIR: cwd, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
      CODEX_HOME: cwd, DSH_HOME: cwd,
    });
    const output = await runStreaming(command, probe.args, {
      cwd, env, signal, input: "input" in probe ? probe.input : undefined,
    });
    // dsh 0.3.0-rc.3 在架构含无法投影的校验规则时输出完整 JSON 并以 1 退出。
    const warning = tool === "dsh" && output.exitCode === 1 && output.stderr.startsWith("dsh: warning:");
    if (output.exitCode !== 0 && !warning) return null;
    return uniqueModels(probe.models(output.stdout));
  } finally {
    await fs.rm(cwd, { recursive: true, maxRetries: 5 });
  }
}
