import { promises as fs } from "node:fs";
import path from "node:path";
import { AppError, errorMessage } from "../contract/errors.ts";
import type { ImageHost } from "../contract/settings.ts";
import { appDataRoot, type PlatformContext } from "../settings/dataDir.ts";
import { isPlainObject } from "../util/text.ts";

/**
 * PicGo 的配置文件（C-3，docs/architecture.md 3.7 节）：Windows 是 %APPDATA%\picgo\data.json，
 * macOS 是 ~/Library/Application Support/picgo/data.json（〔待验证：M7，Mac〕）
 */
export function picgoConfigFile(options: PlatformContext = {}): string {
  const platform = options.platform ?? process.platform;
  return (platform === "win32" ? path.win32 : path.posix).join(appDataRoot(options), "picgo", "data.json");
}

/** 配置里阿里云 OSS 的那一段：picBed.aliyun；没有就取 uploader.aliyun 里 defaultId 指的那一份 */
export function picgoAliyun(config: unknown): Record<string, unknown> | null {
  if (!isPlainObject(config)) {
    return null;
  }
  const picBed = config.picBed;
  if (isPlainObject(picBed) && isPlainObject(picBed.aliyun)) {
    return picBed.aliyun;
  }
  const uploader = config.uploader;
  const aliyun = isPlainObject(uploader) ? uploader.aliyun : undefined;
  if (!isPlainObject(aliyun) || !Array.isArray(aliyun.configList)) {
    return null;
  }
  const found: unknown = aliyun.configList.find((item: unknown) => isPlainObject(item) && item._id === aliyun.defaultId);
  return isPlainObject(found) ? found : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 读 PicGo 的配置，取阿里云 OSS 那一段（C-3）：AccessKey ID、Bucket、地域（area）、存储路径（path）、自定义域名（customUrl）
 * 交给界面填进表单；AccessKey Secret 单独交出，由调用方直接存进 SecretStore，不交给界面。
 * 文件不在、读不出来、没有阿里云那一段时报 not_found，写明原因
 */
export async function readPicgo(file: string): Promise<{ host: ImageHost; accessKeySecret: string }> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    throw new AppError(
      "not_found",
      missing ? `没找到 PicGo 的配置文件（${file}），这台电脑上是不是没装 PicGo？` : `读不了 PicGo 的配置文件（${file}）：${errorMessage(error)}`,
    );
  }
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new AppError("not_found", `PicGo 的配置文件不是合法的 JSON（${file}）`);
  }
  const aliyun = picgoAliyun(config);
  if (!aliyun) {
    throw new AppError("not_found", "PicGo 里没配阿里云 OSS");
  }
  return {
    host: {
      provider: "aliyun-oss",
      accessKeyId: text(aliyun.accessKeyId),
      bucket: text(aliyun.bucket),
      region: text(aliyun.area),
      path: text(aliyun.path),
      domain: text(aliyun.customUrl),
    },
    accessKeySecret: text(aliyun.accessKeySecret),
  };
}
