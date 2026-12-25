import { describe, expect, it } from "vitest";
import * as claude from "../../src/ai/runners/claude.ts";
import * as codex from "../../src/ai/runners/codex.ts";

function initialized(models: unknown[], request_id = "1", subtype = "success", type = "control_response"): string {
  return JSON.stringify({ type, response: { request_id, subtype, response: { models, account: { email: "private" } } } });
}

describe("AI-03 本机模型清单", () => {
  it("Claude 从本次握手取具体型号和各自的档位，略去无型号的默认项", () => {
    const output = initialized([
      { value: "default", resolvedModel: "new-opus", supportedEffortLevels: ["medium", "max"] },
      { value: "sonnet", resolvedModel: "new-sonnet", supportedEffortLevels: ["custom"] },
      null,
      { value: "explicit" },
      { value: "default" },
      {},
    ]);
    expect(claude.models(`启动信息\n${output}\r\n`)).toEqual([
      { id: "new-opus", efforts: ["medium", "max"] },
      { id: "new-sonnet", efforts: ["custom"] },
      { id: "explicit", efforts: [] },
    ]);
  });

  it("Claude 不采纳其他事件、不同请求或失败响应里的模型", () => {
    const rows = [{ value: "other" }];
    const unrelated = [initialized(rows, "2"), initialized(rows, "1", "error"), initialized(rows, "1", "success", "system")];
    expect(claude.models(unrelated.join("\n"))).toEqual([]);
  });

  it("Codex 只列可见型号，保留各自的档位和顺序，跳过 ultra 与 persistent", () => {
    const levels = (...values: string[]) => values.map((effort) => ({ effort, description: "本机描述" }));
    const models = [
      { slug: "new-gpt", visibility: "list", supported_reasoning_levels: levels("low", "ultra", "xhigh", "persistent", "max") },
      { slug: "hidden", visibility: "hide", supported_reasoning_levels: levels("low") },
      { slug: "another", visibility: "list", supported_reasoning_levels: levels("custom") },
      { slug: "plain", visibility: "list" },
      { slug: "unknown" },
    ];
    expect(codex.models(JSON.stringify({ models }))).toEqual([
      { id: "new-gpt", efforts: ["low", "xhigh", "max"] },
      { id: "another", efforts: ["custom"] },
      { id: "plain", efforts: [] },
    ]);
  });

  it("Codex 不从未知响应推断模型", () => {
    expect(codex.models("错误")).toEqual([]);
    expect(codex.models('{"models":"unknown"}')).toEqual([]);
  });
});
