import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import * as dsh from "../../src/ai/runners/dsh.ts";

const provider = (name: string, ref: string) => ({
  if: { properties: { name: { const: `@deepseek-ai/dsh-llm-${name}` } } },
  then: { properties: { config: { anyOf: [{ $ref: ref }] } } },
});
const account = provider("deepseek-account", "#/$defs/config74");
const schema = (ref: string, reasoningEffort?: unknown) =>
  JSON.stringify({
    $defs: {
      entry: { allOf: [account, provider("deepseek-api-key", ref)] },
      config74: { anyOf: [{ properties: { models: { default: [{ id: "account-only" }] } } }] },
      config91: {
        anyOf: [
          { properties: { models: { default: [{ id: "flash-next" }, { name: "无编号" }, { id: "pro-next" }] }, reasoningEffort } },
          { $ref: "#/$defs/loaderExpression" },
        ],
      },
    },
  });

describe("AI-03 DeepSeek Harness 本机能力", () => {
  it("按官方 API key 插件的引用选择模型，只读该配置声明的强度", () => {
    const efforts = ["off", "low", "high", "max", "future"];
    const choices = { anyOf: [{ anyOf: [{ anyOf: efforts.map((value) => ({ const: value })) }, { type: "null" }] }, { $ref: "#/$defs/loaderExpression" }] };
    expect(dsh.models(schema("#/$defs/config91", choices))).toEqual([{ id: "flash-next", efforts }, { id: "pro-next", efforts }]);
  });

  it("没有枚举时保留模型，无匹配插件或无效引用时不臆测模型", () => {
    expect(dsh.models(schema("#/$defs/config91"))).toEqual([{ id: "flash-next", efforts: [] }, { id: "pro-next", efforts: [] }]);
    expect(dsh.models(JSON.stringify({ $defs: { entry: { allOf: [account] } } }))).toEqual([]);
    expect(dsh.models(schema("#/$defs/missing"))).toEqual([]);
    expect(dsh.models(schema("external/config91"))).toEqual([]);
    expect(dsh.models("unknown option --dump-config-schema")).toEqual([]);
  });

  it.each(["off", "low", "high", "max"])("在指定模型的本次补丁里写入 %s", (effort) => {
    const model = "pro-next";
    const patch = dsh.files(false, "scratch", undefined, { model, effort })["dsh.patch.yml"] ?? "";
    expect(parseYaml(patch)).toContainEqual({ id: "agent-default-model", config: { provider: "deepseek-official", model, reasoningEffort: effort } });
  });
});
