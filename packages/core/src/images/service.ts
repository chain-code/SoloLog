import { AppError, errorMessage } from "../contract/errors.ts";
import type { ImageHost, ImageTestResult, Settings } from "../contract/settings.ts";
import type { Logger } from "../logger.ts";
import { IMAGE_HOST_SECRET, type SecretStore } from "../settings/secrets.ts";
import { imageUrl, objectPrefix } from "../contract/images.ts";
import { createOssClient, type OssClient, type OssTarget, ossError, putImage, testUpload } from "./oss.ts";
import { picgoConfigFile, readPicgo } from "./picgo.ts";

/** 图床要用的 core 里的东西（context.ts 装配时给），加上应用、测试另给的几项 */
export interface ImageDeps {
  logger: Logger;
  settings(): Settings;
  /** 密钥（X-5）：AccessKey Secret 从这里解出来，只交给 oss.ts；从 PicGo 导入时直接存进来 */
  secrets: Pick<SecretStore, "get" | "set">;
  /** 测试用的假 OSS 服务（只有没打包时认的 SOLOLOG_OSS_ENDPOINT，docs/architecture.md 3.7、第 9 节）：请求都发到这里 */
  endpoint?: string;
  /** PicGo 的配置文件；不给就按系统算（测试另给，只有没打包时认的 SOLOLOG_PICGO_CONFIG） */
  picgoFile?: string;
  /** 测试：假的 OSS 客户端（照 ali-oss 的接口，12.1 节） */
  client?: (target: OssTarget) => OssClient;
  /** 测试：现在的时间（文件名用） */
  now?: () => Date;
}

/** createCore 用的图床服务（3.7 节）：应用注入 ImageService（从 @sololog/core/images 引入）；MCP 不注入 */
export type ImageBackend = Pick<ImageService, "upload" | "test" | "importPicgo">;
export type ImageFactory = (deps: ImageDeps) => ImageBackend;

/** 必填的几项（缺哪项报 not_configured，details.setting 指出是哪一项） */
const REQUIRED: ReadonlyArray<[key: "accessKeyId" | "bucket" | "region", label: string]> = [
  ["accessKeyId", "AccessKey ID"],
  ["bucket", "Bucket"],
  ["region", "地域"],
];

/**
 * 图床（E-10、C-3、X-5，docs/architecture.md 3.7 节）：传图、测试、从 PicGo 导入。只在应用的主进程里用，
 * 单独的入口 @sololog/core/images：MCP 的单文件里没有它，也没有 ali-oss。
 */
export class ImageService {
  readonly #deps: ImageDeps;

  constructor(deps: ImageDeps) {
    this.#deps = deps;
  }

  /** 连 Bucket 要的：设置里的几项和存好的密钥；缺哪项报 not_configured */
  async #target(host: ImageHost): Promise<OssTarget> {
    for (const [key, label] of REQUIRED) {
      if (!host[key].trim()) {
        throw new AppError("not_configured", `还没配图床：没填${label}`, { setting: `imageHost.${key}` });
      }
    }
    const secret = await this.#deps.secrets.get(IMAGE_HOST_SECRET);
    if (!secret) {
      throw new AppError("not_configured", "还没配图床：没填 AccessKey Secret", { setting: "imageHost.accessKeySecret" });
    }
    return {
      accessKeyId: host.accessKeyId.trim(),
      accessKeySecret: secret,
      bucket: host.bucket.trim(),
      region: host.region.trim(),
      ...(this.#deps.endpoint ? { endpoint: this.#deps.endpoint } : {}),
    };
  }

  #client(target: OssTarget): OssClient {
    try {
      return (this.#deps.client ?? createOssClient)(target);
    } catch (error) {
      // ali-oss 建客户端时就检查 Bucket 的名字
      throw new AppError("image_error", `图床的设置不对：${errorMessage(error)}`);
    }
  }

  /** E-10：传一张粘贴、拖进正文的图片，返回它的网址。还没配图床时不传，报 not_configured */
  async upload(bytes: Uint8Array, type: string): Promise<{ url: string }> {
    const host = this.#deps.settings().imageHost;
    const client = this.#client(await this.#target(host));
    const name = await putImage(client, objectPrefix(host.path), bytes, type, this.#deps.now?.() ?? new Date());
    this.#deps.logger.info(`已传到图床：${name}`);
    return { url: imageUrl(host, name) };
  }

  /** C-3 的「测试」：用表单里正填着的值（还没保存也算）和存好的密钥，传一个小文件再删掉；不抛错，失败时说明原因 */
  async test(config: ImageHost): Promise<ImageTestResult> {
    try {
      return await testUpload(this.#client(await this.#target(config)), objectPrefix(config.path));
    } catch (error) {
      return { ok: false, message: ossError(error).message };
    }
  }

  /** C-3 的「从 PicGo 导入」：AccessKey Secret 直接存好（不交给界面），其余项交给界面填进表单 */
  async importPicgo(): Promise<ImageHost> {
    const { host, accessKeySecret } = await readPicgo(this.#deps.picgoFile ?? picgoConfigFile());
    if (accessKeySecret) {
      await this.#deps.secrets.set(IMAGE_HOST_SECRET, accessKeySecret);
    }
    this.#deps.logger.info("已从 PicGo 导入图床的设置");
    return host;
  }
}
