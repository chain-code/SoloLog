import type { ImageHost } from "./settings.ts";

export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(["svg", "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"]);

/** 存储路径（C-3）：去掉开头的 /，不以 / 结尾的补上；不填时放在 Bucket 根目录 */
export function objectPrefix(storagePath: string): string {
  const trimmed = storagePath.trim().replace(/^\/+/, "");
  return !trimmed || trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/** 文件名（E-10）：上传时的本地时间 YYYYMMDDHHmmss；同一秒的第 n 个名字（n ≥ 2）加 -n */
export function imageFileName(now: Date, extension: string, attempt: number): string {
  const parts = [now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()];
  const stamp = String(now.getFullYear()).padStart(4, "0") + parts.map(value => String(value).padStart(2, "0")).join("");
  return `${stamp}${attempt > 1 ? `-${attempt}` : ""}.${extension}`;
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
