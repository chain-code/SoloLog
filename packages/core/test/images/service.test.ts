import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ImageHost } from "../../src/contract/settings.ts";
import { defaultSettings } from "../../src/contract/settings.ts";
import { createCore } from "../../src/context.ts";
import type { OssClient, OssTarget } from "../../src/images/oss.ts";
import { ImageService } from "../../src/images/service.ts";
import { silentLogger } from "../../src/logger.ts";
import { IMAGE_HOST_SECRET, type SecretCipher, SecretStore } from "../../src/settings/secrets.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const NOW = new Date(2026, 10, 26, 14, 25, 1);
const HOST: ImageHost = { provider: "aliyun-oss", accessKeyId: " LTAI ", bucket: "test-bucket", region: "oss-cn-hangzhou", path: "/img", domain: "" };
const SECRET = "very-secret-value";

/** 假的系统加密：倒过来再加个前缀，能看出存的不是明文 */
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (plain) => new TextEncoder().encode(`enc:${[...plain].reverse().join("")}`),
  decrypt: (bytes) => [...new TextDecoder().decode(bytes).slice(4)].reverse().join(""),
};

interface Options {
  host?: Partial<ImageHost>;
  secret?: string | null;
  picgo?: unknown;
}

/** 图床服务加一个记下请求的假客户端；secret 为 null 时没存密钥 */
async function setup({ host = {}, secret = SECRET, picgo }: Options = {}) {
  const dataDir = await tempDir("data");
  const secrets = new SecretStore(dataDir, cipher);
  if (secret) {
    await secrets.set(IMAGE_HOST_SECRET, secret);
  }
  const picgoFile = path.join(dataDir, "picgo.json");
  if (picgo !== undefined) {
    await fs.writeFile(picgoFile, JSON.stringify(picgo));
  }
  const targets: OssTarget[] = [];
  const puts: string[] = [];
  const logs: string[] = [];
  const log = (message: string, error?: unknown) => void logs.push(`${message}${error ? String(error) : ""}`);
  const settings = { ...defaultSettings(), imageHost: { ...HOST, ...host } };
  const service = new ImageService({
    logger: { ...silentLogger, info: log, warn: log, error: log },
    settings: () => settings,
    secrets,
    picgoFile,
    now: () => NOW,
    client: (target): OssClient => {
      targets.push(target);
      return {
        put: async (name) => void puts.push(name),
        delete: async () => undefined,
      };
    },
  });
  return { service, secrets, targets, puts, logs, settings };
}

describe("图床服务（E-10、C-3、X-5，docs/architecture.md 3.7 节）", () => {
  it("E-10 用设置里的几项和存好的密钥传，返回网址；日志里没有密钥", async () => {
    const { service, targets, puts, logs } = await setup();
    expect(await service.upload(PNG, "image/png")).toEqual({ url: "https://test-bucket.oss-cn-hangzhou.aliyuncs.com/img/20261126142501.png" });
    expect(targets).toEqual([{ accessKeyId: "LTAI", accessKeySecret: SECRET, bucket: "test-bucket", region: "oss-cn-hangzhou" }]);
    expect(puts).toEqual(["img/20261126142501.png"]);
    expect(logs.join("\n")).toContain("img/20261126142501.png");
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("E-10 还没配图床：缺哪项就报 not_configured（details.setting），不发请求", async () => {
    for (const [key, label] of [["accessKeyId", "AccessKey ID"], ["bucket", "Bucket"], ["region", "地域"]] as const) {
      const { service, targets } = await setup({ host: { [key]: "  " } });
      await expect(service.upload(PNG, "image/png")).rejects.toMatchObject({
        code: "not_configured",
        message: `还没配图床：没填${label}`,
        details: { setting: `imageHost.${key}` },
      });
      expect(targets).toEqual([]);
    }
    const noSecret = await setup({ secret: null });
    await expect(noSecret.service.upload(PNG, "image/png")).rejects.toMatchObject({
      code: "not_configured",
      details: { setting: "imageHost.accessKeySecret" },
    });
    expect(noSecret.targets).toEqual([]);
  });

  it("C-3「测试」用表单里正填着的值（还没保存也算）和存好的密钥；缺项时说明，不抛错", async () => {
    const { service, targets, puts } = await setup();
    expect(await service.test({ ...HOST, bucket: "form-bucket", path: "表单/" })).toEqual({ ok: true, message: "能用：传了一个测试文件，又删掉了" });
    expect(targets[0]).toMatchObject({ bucket: "form-bucket", accessKeySecret: SECRET });
    expect(puts[0]).toMatch(/^表单\/sololog-test-[0-9a-f]{8}\.txt$/);
    expect(await service.test({ ...HOST, bucket: "" })).toEqual({ ok: false, message: "还没配图床：没填Bucket" });
    const noSecret = await setup({ secret: null });
    expect(await noSecret.service.test(HOST)).toEqual({ ok: false, message: "还没配图床：没填 AccessKey Secret" });
  });

  it("C-3 Bucket 的名字不合规：真的 ali-oss 建客户端时就不认，换成 image_error", async () => {
    const dataDir = await tempDir("data");
    const secrets = new SecretStore(dataDir, cipher);
    await secrets.set(IMAGE_HOST_SECRET, SECRET);
    const settings = { ...defaultSettings(), imageHost: { ...HOST, bucket: "Bad_Bucket 名" } };
    const service = new ImageService({ logger: silentLogger, settings: () => settings, secrets });
    await expect(service.upload(PNG, "image/png")).rejects.toMatchObject({ code: "image_error", message: expect.stringContaining("图床的设置不对") });
    expect(await service.test(settings.imageHost)).toEqual({ ok: false, message: expect.stringContaining("图床的设置不对") });
  });

  it("C-3 从 PicGo 导入：密钥直接存好，交给界面的里没有；其余项只填表单，不改设置", async () => {
    const aliyun = { accessKeyId: "LTAI-picgo", accessKeySecret: "picgo-secret", bucket: "picgo-bucket", area: "oss-cn-beijing", path: "", customUrl: "" };
    const { service, secrets, settings } = await setup({ secret: null, picgo: { picBed: { aliyun } } });
    const host = await service.importPicgo();
    expect(host).toEqual({ provider: "aliyun-oss", accessKeyId: "LTAI-picgo", bucket: "picgo-bucket", region: "oss-cn-beijing", path: "", domain: "" });
    expect(JSON.stringify(host)).not.toContain("picgo-secret");
    expect(await secrets.get(IMAGE_HOST_SECRET)).toBe("picgo-secret");
    expect(settings.imageHost).toEqual(HOST);
  });

  it("C-3 PicGo 里没填密钥：原来存着的不动；没配阿里云、没装 PicGo 时报 not_found", async () => {
    const kept = await setup({ picgo: { picBed: { aliyun: { accessKeyId: "LTAI", bucket: "b", area: "oss-cn-beijing" } } } });
    await kept.service.importPicgo();
    expect(await kept.secrets.get(IMAGE_HOST_SECRET)).toBe(SECRET);
    await expect((await setup({ picgo: { picBed: {} } })).service.importPicgo()).rejects.toMatchObject({ code: "not_found" });
    await expect((await setup()).service.importPicgo()).rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("是不是没装 PicGo") });
  });
});

describe("图床的装配（createCore）", () => {
  it("C-3、X-5 设置存在 settings.json，密钥加密存在 secrets.json；对外只给「填没填」，可以清除", async () => {
    const dataDir = await tempDir("data");
    const core = await createCore({
      dataDir,
      mode: "test",
      logger: silentLogger,
      legacyFile: "none",
      cipher,
      images: (deps) => new ImageService({ ...deps, now: () => NOW, client: () => ({ put: async () => undefined, delete: async () => undefined }) }),
    });
    expect(await core.secrets.status()).toEqual({ filled: false, unavailable: null });
    await core.secrets.set(`  ${SECRET} `);
    await core.settings.save({ imageHost: { ...HOST, accessKeyId: "LTAI" } });
    expect(await core.secrets.status()).toEqual({ filled: true, unavailable: null });
    expect(await core.images.upload(PNG, "image/png")).toEqual({ url: "https://test-bucket.oss-cn-hangzhou.aliyuncs.com/img/20261126142501.png" });
    const settingsFile = await fs.readFile(path.join(dataDir, "settings.json"), "utf8");
    expect(JSON.parse(settingsFile)).toMatchObject({ imageHost: { accessKeyId: "LTAI", bucket: "test-bucket" } });
    expect(settingsFile).not.toContain(SECRET);
    expect(await fs.readFile(path.join(dataDir, "secrets.json"), "utf8")).not.toContain(SECRET);
    expect(JSON.stringify(await core.settings.view())).not.toContain(SECRET);
    await core.secrets.clear();
    expect(await core.secrets.status()).toEqual({ filled: false, unavailable: null });
    await expect(core.images.upload(PNG, "image/png")).rejects.toMatchObject({ code: "not_configured" });
    await core.close();
  });

  it("M-1 不注入图床（MCP）：传图、导入报 not_configured，测试说明原因；没有系统加密时不能存密钥", async () => {
    const core = await createCore({ dataDir: await tempDir("data"), mode: "mcp", logger: silentLogger, watch: false, index: false });
    await expect(core.images.upload(PNG, "image/png")).rejects.toMatchObject({ code: "not_configured" });
    await expect(core.images.importPicgo()).rejects.toMatchObject({ code: "not_configured" });
    expect(await core.images.test(HOST)).toEqual({ ok: false, message: expect.stringContaining("只有应用里能传") });
    expect(await core.secrets.status()).toEqual({ filled: false, unavailable: expect.any(String) });
    await expect(core.secrets.set("x")).rejects.toMatchObject({ code: "not_configured" });
    await core.close();
  });
});
