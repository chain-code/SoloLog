/**
 * 假的 AI 服务（单元测试、端到端测试共用）：按脚本生成 Anthropic Messages 接口的流式事件（SSE）、Voyage 的 embeddings 返回。
 * 走真实的 SDK：单元测试把 fakeFetch 交给 SDK 的 fetch 选项，端到端测试在本地 HTTP 服务里返回同样的内容。
 */

/** 回答里的一段：文字，可以带引用 */
export interface ScriptedText {
  text: string;
  citations?: Array<{ document_index: number; cited_text: string; document_title?: string }>;
}

export interface ScriptedAnswer {
  model?: string;
  /** 先吐一个思考块（带签名，文字为空：display 是 omitted 时就是这样） */
  thinking?: boolean;
  /** 依次的文字块；字符串就是不带引用的一块 */
  texts: Array<string | ScriptedText>;
  /** 每块文字拆成几次 text_delta 吐出 */
  pieces?: number;
  stopReason?: "end_turn" | "max_tokens" | "refusal";
  stopDetails?: { category: string | null; explanation: string | null };
  /** 在第几块文字之前插一个回退块（中途被拒绝、换了模型） */
  fallbackBefore?: { index: number; from: string; to: string };
  usage?: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
}

type Event = Record<string, unknown> & { type: string };

/** 按脚本生成一次流式回答的事件 */
export function claudeEvents(answer: ScriptedAnswer): Event[] {
  const model = answer.model ?? "claude-opus-5-5";
  const usage = answer.usage ?? { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 800, cache_creation_input_tokens: 0 };
  const events: Event[] = [
    {
      type: "message_start",
      message: {
        id: "msg_fake",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        stop_details: null,
        usage: { ...usage, output_tokens: 1 },
      },
    },
  ];
  let index = 0;
  if (answer.thinking) {
    events.push(
      { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } },
      { type: "content_block_delta", index, delta: { type: "signature_delta", signature: "sig-fake" } },
      { type: "content_block_stop", index },
    );
    index += 1;
  }
  answer.texts.forEach((item, position) => {
    if (answer.fallbackBefore && answer.fallbackBefore.index === position) {
      events.push(
        {
          type: "content_block_start",
          index,
          content_block: { type: "fallback", from: { model: answer.fallbackBefore.from }, to: { model: answer.fallbackBefore.to } },
        },
        { type: "content_block_stop", index },
      );
      index += 1;
    }
    const block = typeof item === "string" ? { text: item } : item;
    events.push({ type: "content_block_start", index, content_block: { type: "text", text: "", citations: null } });
    const pieces = Math.max(1, answer.pieces ?? 2);
    const size = Math.ceil(block.text.length / pieces) || 1;
    for (let start = 0; start < block.text.length; start += size) {
      events.push({ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text.slice(start, start + size) } });
    }
    for (const citation of block.citations ?? []) {
      events.push({
        type: "content_block_delta",
        index,
        delta: {
          type: "citations_delta",
          citation: {
            type: "char_location",
            cited_text: citation.cited_text,
            document_index: citation.document_index,
            document_title: citation.document_title ?? null,
            start_char_index: 0,
            end_char_index: citation.cited_text.length,
            file_id: null,
          },
        },
      });
    }
    events.push({ type: "content_block_stop", index });
    index += 1;
  });
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: answer.stopReason ?? "end_turn", stop_sequence: null, stop_details: answer.stopDetails ?? null },
      usage: { output_tokens: usage.output_tokens },
    },
    { type: "message_stop" },
  );
  return events;
}

/** 结构化输出（写作辅助、整理建议）：一个文字块，内容是 JSON */
export function claudeJson(value: unknown, model?: string): Event[] {
  return claudeEvents({ texts: [JSON.stringify(value)], thinking: true, ...(model ? { model } : {}) });
}

export function sseText(events: readonly Event[]): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** SSE 的响应；delayMs 给了时每个事件之间停一下（测停止、流式显示） */
export function sseResponse(events: readonly Event[], delayMs = 0): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const event of events) {
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        try {
          controller.enqueue(encoder.encode(sseText([event])));
        } catch {
          return; // 读的那边已经取消了
        }
      }
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_fake" } });
}

export function jsonResponse(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "request-id": "req_fake" } });
}

/** Anthropic 的错误响应 */
export function claudeError(status: number, type: string, message: string): Response {
  return jsonResponse(status, { type: "error", error: { type, message } });
}

/** 按文字算一个确定的假向量（同样的字给同样的向量），维数 dims */
export function fakeVector(text: string, dims = 8): number[] {
  const vector = new Array<number>(dims).fill(0);
  [...text].forEach((char, position) => {
    const slot = (char.codePointAt(0) ?? 0) % dims;
    vector[slot] = (vector[slot] ?? 0) + 1 + (position % 3) * 0.01;
  });
  return vector;
}

/** Voyage embeddings 的返回（线上的格式：snake_case） */
export function voyageResponse(inputs: readonly string[], vectorOf: (text: string) => number[] = (text) => fakeVector(text)): Response {
  return jsonResponse(200, {
    object: "list",
    data: inputs.map((text, index) => ({ object: "embedding", embedding: vectorOf(text), index })),
    model: "voyage-4-large",
    usage: { total_tokens: inputs.join("").length },
  });
}

/** 一次请求：地址、方法、请求体（JSON 解析过的） */
export interface FakeRequest {
  url: string;
  method: string;
  body: unknown;
  headers: Headers;
  signal: AbortSignal | null;
}

function abortError(): DOMException {
  return new DOMException("This operation was aborted", "AbortError");
}

/** 和真实的 fetch 一样：中止信号一到，正文的流就报错断开（不然停止以后流还会接着吐） */
function abortable(response: Response, signal: AbortSignal | null): Response {
  if (!signal || !response.body) {
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const onAbort = () => {
        try {
          controller.error(abortError());
        } catch {
          // 已经结束了
        }
        void reader.cancel().catch(() => undefined);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      void (async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            controller.enqueue(value);
          }
          controller.close();
        } catch {
          // 中止了
        } finally {
          signal.removeEventListener("abort", onAbort);
        }
      })();
    },
    cancel() {
      void reader.cancel().catch(() => undefined);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

/** 假的 fetch：每次请求交给 handler，记下全部请求；中止信号的行为和真实的 fetch 一样 */
export function fakeFetch(handler: (request: FakeRequest) => Response | Promise<Response>) {
  const requests: FakeRequest[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const text = typeof init?.body === "string" ? init.body : "";
    const signal = init?.signal ?? null;
    const request: FakeRequest = {
      url,
      method: init?.method ?? "GET",
      body: text ? (JSON.parse(text) as unknown) : null,
      headers: new Headers(init?.headers),
      signal,
    };
    requests.push(request);
    if (signal?.aborted) {
      throw abortError();
    }
    // 和真实的 fetch 一样：还在等响应时中止也立刻拒绝
    const response = await new Promise<Response>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal?.addEventListener("abort", onAbort, { once: true });
      Promise.resolve(handler(request))
        .then(resolve, reject)
        .finally(() => signal?.removeEventListener("abort", onAbort));
    });
    return abortable(response, signal);
  };
  return { fetch: fetchImpl as typeof fetch, requests };
}
