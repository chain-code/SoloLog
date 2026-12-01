import { randomBytes } from "node:crypto";
import OSS from "ali-oss";
import dayjs from "dayjs";
import mime from "mime";
import { AppError, isAppError } from "../contract/errors.ts";
import type { ImageHost, ImageTestResult } from "../contract/settings.ts";

/**
 * 用到的 ali-oss 的两个方法（照它的接口写；单元测试换成假的，docs/architecture.md 12.1 节）。
 * 出错时 ali-oss 给的错误带 code（OSS 的错误码）、status（HTTP 状态；-1 是连不上，-2 是超时）
 */
export interface OssClient {
  put(name: string, content: Buffer, options: { mime: string; headers: Record<string, string> }): Promise<unknown>;
  delete(name: string): Promise<unknown>;
}

/** 连一个 Bucket 要的：设置里的几项加上密钥；endpoint 是测试用的假 OSS 服务（SOLOLOG_OSS_ENDPOINT，3.7 节） */
export interface OssTarget {
  accessKeyId: string;
  accessKeySecret: string;
  bucket: string;
  region: string;
  endpoint?: string;
}

/** 一次请求最多等多久（3.7 节） */
const TIMEOUT_MS = 60_000;
/** 同一秒传了好几张：文件名最多试这么多个（3.7 节） */
export const MAX_NAME_ATTEMPTS = 20;
/** 已有同名的对象时 OSS 拒绝，不覆盖（3.7 节） */
const NO_OVERWRITE = { "x-oss-forbid-overwrite": "true" };
/** K-4 的图片类型（扩展名，同 vault/paths.ts）；类型名 → 扩展名交给 mime */
const IMAGE_EXTENSIONS = new Set(["svg", "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

/**
 * ali-oss 的客户端（X-5）：密钥只在本机给请求签名，发出去的是 AccessKey ID 和签名；只连 Bucket 所在地域的 HTTPS 地址
 * （测试时连 endpoint）。Bucket 的名字不合规时它直接抛错，由调用方换成 image_error
 */
export function createOssClient(target: OssTarget): OssClient {
  return new OSS({
    accessKeyId: target.accessKeyId,
    accessKeySecret: target.accessKeySecret,
    bucket: target.bucket,
    region: target.region,
    secure: true,
    timeout: TIMEOUT_MS,
    ...(target.endpoint ? { endpoint: target.endpoint } : {}),
  });
}

/** 图片的扩展名（E-10）：按图片的类型；不是 K-4 的图片类型就拒绝 */
export function imageExtension(type: string): string {
  const extension = mime.getExtension(type.trim().toLowerCase()) ?? "";
  if (!IMAGE_EXTENSIONS.has(extension)) {
    throw new AppError("bad_request", `不支持的图片类型：${type || "未知"}`);
  }
  return extension;
}

/** 存储路径（C-3）：去掉开头的 /，不以 / 结尾的补上；不填时放在 Bucket 根目录 */
export function objectPrefix(storagePath: string): string {
  const trimmed = storagePath.trim().replace(/^\/+/, "");
  return !trimmed || trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** 文件名（E-10）：上传时的本地时间 YYYYMMDDHHmmss；同一秒的第 n 个名字（n ≥ 2）加 -n */
export function imageFileName(now: Date, extension: string, attempt = 1): string {
  return `${dayjs(now).format("YYYYMMDDHHmmss")}${attempt > 1 ? `-${attempt}` : ""}.${extension}`;
}

/**
 * 图片的网址（3.7 节）：有自定义域名用 <域名>/<对象名>（没写 http(s):// 的按 https），否则 https://<bucket>.<地域>.aliyuncs.com/<对象名>；
 * 对象名按段做 URL 编码
 */
export function imageUrl(host: Pick<ImageHost, "bucket" | "region" | "domain">, objectName: string): string {
  const domain = host.domain.trim().replace(/\/+$/, "");
  const base = domain ? (/^https?:\/\//i.test(domain) ? domain : `https://${domain}`) : `https://${host.bucket.trim()}.${host.region.trim()}.aliyuncs.com`;
  return `${base}/${objectName.split("/").map(encodeURIComponent).join("/")}`;
}

interface OssFailure {
  code?: unknown;
  status?: unknown;
  name?: unknown;
  message?: unknown;
}

function failureOf(error: unknown): OssFailure {
  return typeof error === "object" && error !== null ? (error as OssFailure) : {};
}

/** 图床的错误（3.7 节）：按 ali-oss 给的 code、status 分，都换成 image_error */
export function ossError(error: unknown): AppError {
  if (isAppError(error)) {
    return error;
  }
  const failure = failureOf(error);
  const code = typeof failure.code === "string" ? failure.code : "";
  const status = typeof failure.status === "number" ? failure.status : 0;
  const name = typeof failure.name === "string" ? failure.name : "";
  if (code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch") {
    return new AppError("image_error", "图床的密钥不对：检查 AccessKey ID 和 AccessKey Secret", { code });
  }
  if (code === "AccessDenied" && typeof failure.message === "string" && /specified endpoint/i.test(failure.message)) {
    return new AppError("image_error", "地域不对：这个 Bucket 不在填的地域里", { code });
  }
  if (code === "AccessDenied") {
    return new AppError("image_error", "没有权限：这个 AccessKey 不能往这个 Bucket 上传（RAM 子账号要给它上传的权限）", { code });
  }
  if (code === "NoSuchBucket") {
    return new AppError("image_error", "Bucket 或地域不对：OSS 上没有这个 Bucket", { code });
  }
  if (status === -1 || status === -2 || /TimeoutError$|RequestError$/.test(name)) {
    return new AppError("image_error", "连不上图床，请检查网络", { code: code || name });
  }
  const message = typeof failure.message === "string" && failure.message ? failure.message : "未知错误";
  return new AppError("image_error", `图床出错：${message}${code ? `（${code}）` : ""}`, code ? { code } : undefined);
}

/**
 * 传一张图（E-10）：放在存储路径下，按上传时间起名。带 x-oss-forbid-overwrite：已有同名的对象时 OSS 拒绝（FileAlreadyExists），
 * 不覆盖以前传的图（包括 PicGo 传的），依次换成 -2、-3，最多试 20 个名字。返回对象名
 */
export async function putImage(client: OssClient, prefix: string, bytes: Uint8Array, type: string, now: Date): Promise<string> {
  const extension = imageExtension(type);
  const content = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const name = `${prefix}${imageFileName(now, extension, attempt)}`;
    try {
      await client.put(name, content, { mime: type, headers: NO_OVERWRITE });
      return name;
    } catch (error) {
      if (failureOf(error).code !== "FileAlreadyExists") {
        throw ossError(error);
      }
    }
  }
  throw new AppError("image_error", `图床上这一秒的文件名都被占用了（试了 ${MAX_NAME_ATTEMPTS} 个），请再试一次`);
}

/**
 * 测试（C-3）：在存储路径下传一个几个字节的 sololog-test-<随机>.txt，再删掉。
 * 删不掉（只给了上传权限）时说明能上传，请到 OSS 控制台删掉它
 */
export async function testUpload(client: OssClient, prefix: string): Promise<ImageTestResult> {
  const name = `${prefix}sololog-test-${randomBytes(4).toString("hex")}.txt`;
  try {
    await client.put(name, Buffer.from("sololog test\n"), { mime: "text/plain", headers: NO_OVERWRITE });
  } catch (error) {
    return { ok: false, message: ossError(error).message };
  }
  try {
    await client.delete(name);
  } catch {
    return { ok: false, message: `能上传，但删不掉测试文件，请在 OSS 控制台删掉 ${name}` };
  }
  return { ok: true, message: "能用：传了一个测试文件，又删掉了" };
}
