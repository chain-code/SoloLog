import http from "node:http";
import type { AddressInfo } from "node:net";
import { sseText } from "../../core/test/fixtures/fake-ai.ts";

/** 假服务收到的一次请求 */
export interface FakeAiRequest {
  method: string;
  path: string;
  body: unknown;
}

/** 怎么回：SSE 事件（Anthropic 的流式回答）、JSON（Models 接口、Voyage）；delayMs 是事件之间停多久 */
export type FakeAiReply =
  | { events: ReadonlyArray<Record<string, unknown> & { type: string }>; delayMs?: number }
  | { json: unknown; status?: number };

export interface FakeAiServer {
  /** 例如 http://127.0.0.1:12345（应用按 SOLOLOG_ANTHROPIC_BASE_URL 连它；Voyage 的地址是它加 /v1） */
  url: string;
  requests: FakeAiRequest[];
  close(): Promise<void>;
}

/**
 * 端到端测试用的本地假 AI 服务（docs/architecture.md 12.1 节）：在测试进程里监听本机的随机端口，按 handler 回 SSE 或 JSON。
 * 应用本身不监听端口（X-3），连它的是应用主进程里的两个 SDK。
 */
export async function startFakeAi(handler: (request: FakeAiRequest) => FakeAiReply): Promise<FakeAiServer> {
  const requests: FakeAiRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const request: FakeAiRequest = {
        method: req.method ?? "GET",
        path: (req.url ?? "/").split("?")[0] ?? "/",
        body: text ? (JSON.parse(text) as unknown) : null,
      };
      requests.push(request);
      const reply = handler(request);
      if ("json" in reply) {
        res.writeHead(reply.status ?? 200, { "content-type": "application/json", "request-id": "req_fake" });
        res.end(JSON.stringify(reply.json));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_fake" });
      void (async () => {
        for (const event of reply.events) {
          if (res.destroyed) {
            return;
          }
          if (reply.delayMs) {
            await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
          }
          res.write(sseText([event]));
        }
        res.end();
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
