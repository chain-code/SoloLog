import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** 假 OSS 收到的一次请求 */
export interface FakeOssRequest {
  method: string;
  /** 对象名（地址解码以后） */
  name: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface FakeOss {
  /** http://127.0.0.1:<端口>：SOLOLOG_OSS_ENDPOINT 指到它；设置里的自定义域名也填它，正文里的图片就从这里读，不连外网 */
  endpoint: string;
  requests: FakeOssRequest[];
  /** 传上来的对象 */
  objects: Map<string, { type: string; body: Buffer }>;
  /** 接下来的上传、删除都回这个 OSS 错误码；null 恢复正常 */
  fail(method: "PUT" | "DELETE", code: string | null): void;
  /** 上传先压着不回，直到 release()：看上传期间的占位 */
  hold(): void;
  release(): void;
  close(): Promise<void>;
}

const FAILURE_STATUS: Record<string, number> = { AccessDenied: 403, InvalidAccessKeyId: 403, NoSuchBucket: 404 };

/**
 * 端到端测试用的假 OSS 服务（docs/architecture.md 12.1 节）：只做用得到的上传、删除、读。
 * 带 x-oss-forbid-overwrite 时不覆盖已有的对象，和真的一样回 FileAlreadyExists
 */
export async function startFakeOss(): Promise<FakeOss> {
  const requests: FakeOssRequest[] = [];
  const objects: FakeOss["objects"] = new Map();
  const failures = new Map<string, string>();
  let held: Array<() => void> | null = null;

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const method = request.method ?? "";
      const name = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "").slice(1);
      requests.push({ method, name, headers: request.headers });
      const failWith = (code: string, status: number) => {
        response.writeHead(status, { "content-type": "application/xml", "x-oss-request-id": "test" });
        response.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message><RequestId>test</RequestId></Error>`);
      };
      const reply = () => {
        const failure = failures.get(method);
        if (failure) {
          failWith(failure, FAILURE_STATUS[failure] ?? 400);
        } else if (method === "PUT") {
          if (objects.has(name) && request.headers["x-oss-forbid-overwrite"] === "true") {
            failWith("FileAlreadyExists", 409);
            return;
          }
          objects.set(name, { type: String(request.headers["content-type"] ?? ""), body: Buffer.concat(chunks) });
          response.writeHead(200, { "x-oss-request-id": "test", etag: '"test"' });
          response.end();
        } else if (method === "DELETE") {
          objects.delete(name);
          response.writeHead(204, { "x-oss-request-id": "test" });
          response.end();
        } else {
          const object = objects.get(name);
          response.writeHead(object ? 200 : 404, object ? { "content-type": object.type } : {});
          response.end(object?.body);
        }
      };
      if (held && method === "PUT") {
        held.push(reply);
      } else {
        reply();
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    objects,
    fail: (method, code) => {
      if (code) failures.set(method, code);
      else failures.delete(method);
    },
    hold: () => {
      held = [];
    },
    release: () => {
      const waiting = held ?? [];
      held = null;
      waiting.forEach((reply) => reply());
    },
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
