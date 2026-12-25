import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { imageFileName, imageUrl, objectPrefix } from "../../src/contract/images.ts";
import {
  createOssClient,
  imageExtension,
  MAX_NAME_ATTEMPTS,
  type OssClient,
  ossError,
  putImage,
  testUpload,
} from "../../src/images/oss.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const NOW = new Date(2026, 10, 26, 14, 25, 1);

/** ali-oss 报错的样子：带 OSS 的错误码、HTTP 状态 */
function ossFailure(code: string, status: number, message = code): Error {
  return Object.assign(new Error(message), { code, status, name: `${code}Error` });
}

/** 假的 OSS 客户端（照 ali-oss 的接口）：exists 是已经有的对象；带了 x-oss-forbid-overwrite 时不覆盖 */
function fakeClient(options: { exists?: string[]; failPut?: unknown; failDelete?: unknown } = {}) {
  const objects = new Map<string, string>((options.exists ?? []).map((name) => [name, "以前传的"]));
  const puts: Array<{ name: string; mime: string; headers: Record<string, string> }> = [];
  const client: OssClient = {
    async put(name, content, { mime, headers }) {
      puts.push({ name, mime, headers });
      if (options.failPut) {
        throw options.failPut;
      }
      if (objects.has(name) && headers["x-oss-forbid-overwrite"] === "true") {
        throw ossFailure("FileAlreadyExists", 409);
      }
      objects.set(name, content.toString("latin1"));
    },
    async delete(name) {
      if (options.failDelete) {
        throw options.failDelete;
      }
      objects.delete(name);
    },
  };
  return { client, objects, puts };
}

describe("图床的文件名和网址（E-10、C-3，docs/architecture.md 3.7 节）", () => {
  it("E-10 文件名是上传时的本地时间加扩展名，同一秒的第 n 张加 -n", () => {
    expect(imageFileName(NOW, "png", 1)).toBe("20261126142501.png");
    expect(imageFileName(NOW, "png", 2)).toBe("20261126142501-2.png");
    expect(imageFileName(new Date(2026, 0, 2, 3, 4, 5), "webp", 3)).toBe("20260102030405-3.webp");
  });

  it("E-10 扩展名按图片的类型；不是 K-4 的图片类型就拒绝", () => {
    expect(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml"].map(imageExtension)).toEqual([
      "png",
      expect.stringMatching(/^jpe?g$/),
      "gif",
      "webp",
      "bmp",
      "avif",
      "svg",
    ]);
    expect(imageExtension(" IMAGE/PNG ")).toBe("png");
    for (const type of ["", "image/tiff", "image/heic", "video/mp4", "text/html", "application/x-msdownload"]) {
      expect(() => imageExtension(type)).toThrowError(expect.objectContaining({ code: "bad_request" }));
    }
  });

  it("C-3 存储路径：去掉开头的 /，不以 / 结尾的补上；不填放在 Bucket 根目录", () => {
    expect(["", "  ", "/", "img", "img/", "/img", "//blog/2026/"].map(objectPrefix)).toEqual(["", "", "", "img/", "img/", "img/", "blog/2026/"]);
  });

  it("C-3 网址：没填自定义域名用 OSS 的默认网址，填了用它（没写协议的按 https）；对象名按段编码", () => {
    const host = { bucket: "blockchaincode", region: "oss-cn-hangzhou", domain: "" };
    expect(imageUrl(host, "20261126142501.png")).toBe("https://blockchaincode.oss-cn-hangzhou.aliyuncs.com/20261126142501.png");
    expect(imageUrl({ ...host, domain: "https://img.example.com/" }, "a/b.png")).toBe("https://img.example.com/a/b.png");
    expect(imageUrl({ ...host, domain: "img.example.com" }, "a.png")).toBe("https://img.example.com/a.png");
    expect(imageUrl({ ...host, domain: "http://127.0.0.1:8080/pics" }, "a.png")).toBe("http://127.0.0.1:8080/pics/a.png");
    expect(imageUrl(host, "图 片/a b#1.png")).toBe(
      "https://blockchaincode.oss-cn-hangzhou.aliyuncs.com/%E5%9B%BE%20%E7%89%87/a%20b%231.png",
    );
  });
});

describe("传图（E-10）", () => {
  it("E-10 放在存储路径下，带上类型和 x-oss-forbid-overwrite（不覆盖）", async () => {
    const { client, objects, puts } = fakeClient();
    expect(await putImage(client, "img/", PNG, "image/png", NOW)).toBe("img/20261126142501.png");
    expect(puts).toEqual([{ name: "img/20261126142501.png", mime: "image/png", headers: { "x-oss-forbid-overwrite": "true" } }]);
    expect(objects.get("img/20261126142501.png")).toBe(Buffer.from(PNG).toString("latin1"));
  });

  it("E-10 只传这张图的字节：IPC 来的 Uint8Array 可能是一大块内存里的一段", async () => {
    const { client, objects } = fakeClient();
    const block = new Uint8Array([1, 2, ...PNG, 3, 4]);
    await putImage(client, "", block.subarray(2, 6), "image/png", NOW);
    expect(objects.get("20261126142501.png")).toBe(Buffer.from(PNG).toString("latin1"));
  });

  it("E-10 已有同名的（包括 PicGo 传的）不覆盖，依次换成 -2、-3；同时传几张也不会互相覆盖", async () => {
    const taken = fakeClient({ exists: ["20261126142501.png", "20261126142501-2.png"] });
    expect(await putImage(taken.client, "", PNG, "image/png", NOW)).toBe("20261126142501-3.png");
    expect(taken.objects.get("20261126142501.png")).toBe("以前传的");
    expect(taken.objects.get("20261126142501-2.png")).toBe("以前传的");

    const { client, objects } = fakeClient();
    const names = await Promise.all([1, 2, 3].map(() => putImage(client, "", PNG, "image/png", NOW)));
    expect(names.sort()).toEqual(["20261126142501-2.png", "20261126142501-3.png", "20261126142501.png"]);
    expect(objects.size).toBe(3);
  });

  it("E-10 这一秒的名字试满 20 个还都被占用：报 image_error，不再试", async () => {
    const exists = Array.from({ length: MAX_NAME_ATTEMPTS }, (_, index) => imageFileName(NOW, "png", index + 1));
    const { client, puts } = fakeClient({ exists });
    await expect(putImage(client, "", PNG, "image/png", NOW)).rejects.toMatchObject({ code: "image_error" });
    expect(puts).toHaveLength(MAX_NAME_ATTEMPTS);
  });

  it("E-10 别的错误不重试，换成 image_error；类型不对时不发请求", async () => {
    const denied = fakeClient({ failPut: ossFailure("AccessDenied", 403) });
    await expect(putImage(denied.client, "", PNG, "image/png", NOW)).rejects.toMatchObject({ code: "image_error", message: expect.stringContaining("没有权限") });
    expect(denied.puts).toHaveLength(1);
    const wrongType = fakeClient();
    await expect(putImage(wrongType.client, "", PNG, "text/html", NOW)).rejects.toMatchObject({ code: "bad_request" });
    expect(wrongType.puts).toHaveLength(0);
  });
});

describe("图床的错误（docs/architecture.md 3.7 节）", () => {
  it.each([
    [ossFailure("InvalidAccessKeyId", 403), "密钥不对"],
    [ossFailure("SignatureDoesNotMatch", 403), "密钥不对"],
    [ossFailure("AccessDenied", 403), "没有权限"],
    [ossFailure("AccessDenied", 403, "The bucket you are attempting to access must be addressed using the specified endpoint."), "地域不对"],
    [ossFailure("NoSuchBucket", 404), "Bucket 或地域不对"],
    [Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED", status: -1, name: "RequestError" }), "连不上图床，请检查网络"],
    [Object.assign(new Error("timeout"), { code: "ResponseTimeoutError", status: -2, name: "ResponseTimeoutError" }), "连不上图床，请检查网络"],
    [ossFailure("InvalidObjectName", 400, "The specified object is not valid."), "图床出错：The specified object is not valid.（InvalidObjectName）"],
    ["不是 Error", "图床出错：未知错误"],
  ])("按 ali-oss 给的 code、status 换成 image_error：%s", (error, message) => {
    expect(ossError(error)).toMatchObject({ code: "image_error", message: expect.stringContaining(message) });
  });
});

describe("测试（C-3）", () => {
  it("C-3 传一个很小的 sololog-test-<随机>.txt 再删掉，不留东西", async () => {
    const { client, objects, puts } = fakeClient();
    expect(await testUpload(client, "img/")).toEqual({ ok: true, message: "能用：传了一个测试文件，又删掉了" });
    expect(puts).toEqual([{ name: expect.stringMatching(/^img\/sololog-test-[0-9a-f]{8}\.txt$/), mime: "text/plain", headers: { "x-oss-forbid-overwrite": "true" } }]);
    expect(objects.size).toBe(0);
  });

  it("C-3 传不上去说明原因；能传但删不掉（只给了上传权限）时写出要手动删的文件", async () => {
    const wrongKey = fakeClient({ failPut: ossFailure("InvalidAccessKeyId", 403) });
    expect(await testUpload(wrongKey.client, "")).toEqual({ ok: false, message: expect.stringContaining("密钥不对") });
    const noDelete = fakeClient({ failDelete: ossFailure("AccessDenied", 403) });
    const result = await testUpload(noDelete.client, "img/");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^能上传，但删不掉测试文件，请在 OSS 控制台删掉 img\/sololog-test-[0-9a-f]{8}\.txt$/);
    expect(noDelete.objects.size).toBe(1);
  });
});

/** 真的 ali-oss 客户端连本机起的假服务：看它实际发了什么 */
async function withServer(
  handle: (name: string, method: string) => { status: number; body?: string },
  run: (endpoint: string, requests: Array<{ method: string; url: string; headers: string; body: string }>) => Promise<void>,
): Promise<void> {
  const requests: Array<{ method: string; url: string; headers: string; body: string }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = request.url ?? "";
      requests.push({ method: request.method ?? "", url, headers: JSON.stringify(request.headers), body: Buffer.concat(chunks).toString("latin1") });
      const reply = handle(decodeURIComponent(url.slice(1)), request.method ?? "");
      response.writeHead(reply.status, { "x-oss-request-id": "test", ...(reply.body ? { "content-type": "application/xml" } : {}) });
      response.end(reply.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const errorXml = (code: string) => `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${code}</Message><RequestId>test</RequestId></Error>`;
const TARGET = { accessKeyId: "test-id", accessKeySecret: "very-secret-value", bucket: "test-bucket", region: "oss-cn-hangzhou" };

describe("真的 ali-oss 客户端（连本机的假服务）", () => {
  it("X-5 密钥只在本机签名：发出去的地址、请求头、内容里都没有 AccessKey Secret", async () => {
    await withServer(
      // 删除成功时 OSS 回 204
      (_name, method) => ({ status: method === "DELETE" ? 204 : 200 }),
      async (endpoint, requests) => {
        const client = createOssClient({ ...TARGET, endpoint });
        await putImage(client, "img/", PNG, "image/png", NOW);
        await client.delete("img/20261126142501.png");
        expect(requests.map(({ method, url }) => [method, url])).toEqual([
          ["PUT", "/img/20261126142501.png"],
          ["DELETE", "/img/20261126142501.png"],
        ]);
        const [put] = requests;
        expect(JSON.parse(put?.headers ?? "{}")).toMatchObject({
          authorization: expect.stringMatching(/^OSS test-id:/),
          "content-type": "image/png",
          "x-oss-forbid-overwrite": "true",
        });
        expect(put?.body).toBe(Buffer.from(PNG).toString("latin1"));
        expect(JSON.stringify(requests)).not.toContain(TARGET.accessKeySecret);
      },
    );
  });

  it("E-10 OSS 回 FileAlreadyExists 时换下一个名字；没有权限、密钥不对时说明原因", async () => {
    await withServer(
      (name) => (name === "20261126142501.png" ? { status: 409, body: errorXml("FileAlreadyExists") } : { status: 200 }),
      async (endpoint) => {
        expect(await putImage(createOssClient({ ...TARGET, endpoint }), "", PNG, "image/png", NOW)).toBe("20261126142501-2.png");
      },
    );
    for (const [code, message] of [["InvalidAccessKeyId", "密钥不对"], ["AccessDenied", "没有权限"]] as const) {
      await withServer(
        () => ({ status: 403, body: errorXml(code) }),
        async (endpoint) => {
          await expect(putImage(createOssClient({ ...TARGET, endpoint }), "", PNG, "image/png", NOW)).rejects.toMatchObject({
            code: "image_error",
            message: expect.stringContaining(message),
          });
        },
      );
    }
  });

  it("E-10 连不上时报「连不上图床」", async () => {
    // 端口 1 上没有服务
    const client = createOssClient({ ...TARGET, endpoint: "http://127.0.0.1:1" });
    await expect(putImage(client, "", PNG, "image/png", NOW)).rejects.toMatchObject({ code: "image_error", message: "连不上图床，请检查网络" });
  });
});
