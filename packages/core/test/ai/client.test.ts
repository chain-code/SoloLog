import { describe, expect, it } from "vitest";
import { anthropicApi, refusalError, runStream, textOf, usageOf } from "../../src/ai/client.ts";
import { embedBatches, embedText, voyageEmbedder } from "../../src/ai/embed.ts";
import { claudeError, claudeEvents, fakeFetch, jsonResponse, sseResponse, voyageResponse } from "../fixtures/fake-ai.ts";

const PARAMS = { model: "claude-opus-5-5", max_tokens: 1000, messages: [{ role: "user" as const, content: "问题" }] };

describe("对模型的调用（docs/architecture.md 7.1 节）", () => {
  it("A-2 流式：文字的增量依次交出；最终消息带思考块（签名）、带引用的文字块、用量", async () => {
    const fake = fakeFetch(() =>
      sseResponse(
        claudeEvents({
          thinking: true,
          texts: ["PBFT 能容忍", { text: "三分之一的恶意节点。", citations: [{ document_index: 0, cited_text: "能容忍三分之一的恶意节点" }] }],
          pieces: 3,
          usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 700, cache_creation_input_tokens: 50 },
        }),
      ),
    );
    const pieces: string[] = [];
    const outcome = await runStream(anthropicApi("sk-test", { fetch: fake.fetch }), PARAMS, { signal: new AbortController().signal, onText: (text) => pieces.push(text) });
    expect(outcome.stopped).toBe(false);
    expect(pieces.join("")).toBe("PBFT 能容忍三分之一的恶意节点。");
    expect(pieces.length).toBeGreaterThan(2);
    const message = outcome.message;
    expect(message?.content.map((block) => block.type)).toEqual(["thinking", "text", "text"]);
    expect(message?.content[0]).toMatchObject({ type: "thinking", signature: "sig-fake" });
    expect(message?.content[2]).toMatchObject({ citations: [{ type: "char_location", document_index: 0, cited_text: "能容忍三分之一的恶意节点" }] });
    expect(message && textOf(message)).toBe("PBFT 能容忍三分之一的恶意节点。");
    expect(message && usageOf(message)).toEqual({ input: 900, cacheRead: 700, cacheWrite: 50, output: 120 });
    // 请求发到了 beta 的接口，密钥在头里（SDK 1.x 用 Authorization: Bearer）
    expect(fake.requests[0]?.url).toContain("/v1/messages");
    expect(fake.requests[0]?.headers.get("authorization")).toBe("Bearer sk-test");
  });

  it("A-2 停止：已经收到的部分交回来（stopped）；一点都没收到时是 null", async () => {
    const fake = fakeFetch(() => sseResponse(claudeEvents({ texts: ["第一段。", "第二段。", "第三段。"], pieces: 1 }), 30));
    const controller = new AbortController();
    const pieces: string[] = [];
    const outcome = await runStream(anthropicApi("sk", { fetch: fake.fetch }), PARAMS, {
      signal: controller.signal,
      onText: (text) => {
        pieces.push(text);
        if (pieces.length === 2) {
          controller.abort();
        }
      },
    });
    expect(outcome.stopped).toBe(true);
    expect(outcome.message && textOf(outcome.message)).toBe("第一段。第二段。");
    const early = new AbortController();
    early.abort();
    const nothing = await runStream(anthropicApi("sk", { fetch: fake.fetch }), PARAMS, { signal: early.signal });
    expect(nothing).toEqual({ stopped: true, message: null });
  });

  it("A-1 出错时说明原因：密钥不对、模型名不对、服务不可用（SDK 先重试）", async () => {
    const run = (response: () => Response) => runStream(anthropicApi("sk", { fetch: fakeFetch(response).fetch }), PARAMS, { signal: new AbortController().signal });
    await expect(run(() => claudeError(401, "authentication_error", "invalid x-api-key"))).rejects.toMatchObject({ code: "ai_error", message: expect.stringContaining("密钥不对") });
    await expect(run(() => claudeError(404, "not_found_error", "model: x"))).rejects.toMatchObject({ message: expect.stringContaining("找不到模型 claude-opus-5-5") });
    await expect(run(() => claudeError(400, "invalid_request_error", "messages: 参数不对"))).rejects.toMatchObject({ message: "请求被拒绝：messages: 参数不对" });
    let calls = 0;
    const flaky = fakeFetch(() => {
      calls += 1;
      return calls < 3 ? claudeError(529, "overloaded_error", "Overloaded") : sseResponse(claudeEvents({ texts: ["好了"] }));
    });
    const outcome = await runStream(anthropicApi("sk", { fetch: flaky.fetch }), PARAMS, { signal: new AbortController().signal });
    expect(outcome.message && textOf(outcome.message)).toBe("好了");
    expect(calls).toBe(3);
  }, 30_000);

  it("A-2 被安全策略拒绝：stop_reason 是 refusal，原因写进错误；中途换了模型的有 fallback 块", async () => {
    const refused = fakeFetch(() =>
      sseResponse(claudeEvents({ texts: [], stopReason: "refusal", stopDetails: { category: "bio", explanation: "涉及受限的生物学内容" } })),
    );
    const outcome = await runStream(anthropicApi("sk", { fetch: refused.fetch }), PARAMS, { signal: new AbortController().signal });
    expect(outcome.message?.stop_reason).toBe("refusal");
    expect(outcome.message && refusalError(outcome.message)).toMatchObject({ code: "ai_refused", message: "模型拒绝回答：涉及受限的生物学内容" });
    const switched = fakeFetch(() =>
      sseResponse(claudeEvents({ thinking: true, texts: ["前一半，", "后一半。"], fallbackBefore: { index: 1, from: "claude-opus-5-5", to: "claude-opus-5" }, model: "claude-opus-5" })),
    );
    const continued = await runStream(anthropicApi("sk", { fetch: switched.fetch }), PARAMS, { signal: new AbortController().signal });
    expect(continued.message?.content.map((block) => block.type)).toEqual(["thinking", "text", "fallback", "text"]);
    expect(continued.message && textOf(continued.message)).toBe("前一半，后一半。");
  });

  it("A-1 测试密钥：查一下模型（Models 接口），不花额度", async () => {
    const fake = fakeFetch((request) =>
      request.url.includes("/v1/models/claude-opus-5-5")
        ? jsonResponse(200, { id: "claude-opus-5-5", type: "model", display_name: "Claude Opus 5.5", created_at: "2026-10-01T00:00:00Z" })
        : claudeError(404, "not_found_error", "no"),
    );
    await expect(anthropicApi("sk", { fetch: fake.fetch }).checkModel("claude-opus-5-5")).resolves.toBeUndefined();
    await expect(anthropicApi("sk", { fetch: fake.fetch }).checkModel("claude-nope")).rejects.toThrow();
  });
});

describe("向量服务（docs/architecture.md 7.5 节）", () => {
  it("A-8 按 index 对上输入；地址用设置里的；密钥不对时说明原因", async () => {
    const fake = fakeFetch((request) => {
      const body = request.body as { input: string[]; input_type: string; model: string };
      expect(body).toMatchObject({ model: "voyage-4-large", input_type: "document" });
      return voyageResponse(body.input, (text) => [text.length, 1, 0]);
    });
    const embedder = voyageEmbedder({ apiKey: "pa", baseUrl: "https://ai.mongodb.com/v1/", model: "voyage-4-large", fetch: fake.fetch });
    expect(await embedder.embed(["甲", "乙乙"], "document")).toEqual([
      [1, 1, 0],
      [2, 1, 0],
    ]);
    expect(fake.requests[0]?.url).toBe("https://ai.mongodb.com/v1/embeddings");
    const denied = voyageEmbedder({ apiKey: "bad", baseUrl: "https://api.voyageai.com/v1", model: "voyage-4-large", fetch: fakeFetch(() => jsonResponse(401, { detail: "Provided API key is invalid." })).fetch });
    await expect(denied.embed(["x"], "query")).rejects.toMatchObject({ code: "ai_error", message: expect.stringContaining("密钥不对") });
  });

  it("A-2 流到一半服务端推来过载（没有 HTTP 状态）：说服务暂时不可用；旧模型不认 effort 时提示换模型", async () => {
    const events = claudeEvents({ texts: ["前半句"], pieces: 1 });
    const broken = [...events.slice(0, 3), { type: "error", error: { type: "overloaded_error", message: "Overloaded" } }];
    const overloaded = fakeFetch(() => sseResponse(broken));
    await expect(runStream(anthropicApi("sk", { fetch: overloaded.fetch }), PARAMS, { signal: new AbortController().signal })).rejects.toMatchObject({
      code: "ai_error",
      message: "Anthropic 的服务暂时不可用（overloaded_error），请稍后再试",
    });
    const old = fakeFetch(() => jsonResponse(400, { type: "error", error: { type: "invalid_request_error", message: "output_config.effort: not supported" } }));
    await expect(runStream(anthropicApi("sk", { fetch: old.fetch }), PARAMS, { signal: new AbortController().signal })).rejects.toMatchObject({
      message: expect.stringContaining("可能不支持应用用到的 effort、fallbacks 参数"),
    });
  });

  it("A-8 送去的文字是「标题 › 小节」加正文；分批不超过 100 个、6 万字", () => {
    expect(embedText({ docTitle: "共识", heading: "PBFT", text: "正文" })).toBe("共识 › PBFT\n\n正文");
    expect(embedText({ docTitle: "共识", heading: "", text: "正文" })).toBe("共识\n\n正文");
    const many = Array.from({ length: 250 }, (_, index) => `第 ${index} 段`);
    expect(embedBatches(many, (item) => item).map((batch) => batch.length)).toEqual([100, 100, 50]);
    const long = Array.from({ length: 5 }, () => "长".repeat(25_000));
    expect(embedBatches(long, (item) => item).map((batch) => batch.length)).toEqual([2, 2, 1]);
  });
});
