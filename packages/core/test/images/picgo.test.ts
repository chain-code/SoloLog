import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { picgoAliyun, picgoConfigFile, readPicgo } from "../../src/images/picgo.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

/** PicGo 2.4 的 data.json 里阿里云 OSS 那一段（值是编的） */
const ALIYUN = {
  _configName: "Default",
  _id: "id-1",
  accessKeyId: " LTAI-test ",
  accessKeySecret: "secret-test",
  bucket: "test-bucket",
  area: "oss-cn-shanghai",
  path: "img/",
  customUrl: "https://img.example.com",
  options: "",
};
const HOST = { provider: "aliyun-oss", accessKeyId: "LTAI-test", bucket: "test-bucket", region: "oss-cn-shanghai", path: "img/", domain: "https://img.example.com" };

async function configFile(content: unknown): Promise<string> {
  const file = path.join(await tempDir("picgo"), "data.json");
  await fs.writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

describe("从 PicGo 导入（C-3，docs/architecture.md 3.7 节）", () => {
  it("C-3 配置文件的位置：Windows 的 %APPDATA%\\picgo，macOS 的 ~/Library/Application Support/picgo", () => {
    expect(picgoConfigFile({ platform: "win32", env: { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, home: "C:\\Users\\a" })).toBe(
      "C:\\Users\\a\\AppData\\Roaming\\picgo\\data.json",
    );
    expect(picgoConfigFile({ platform: "darwin", env: {}, home: "/Users/a" })).toBe("/Users/a/Library/Application Support/picgo/data.json");
  });

  it("C-3 取 picBed.aliyun：area 是地域、customUrl 是自定义域名；密钥单独交出", async () => {
    const file = await configFile({ picBed: { current: "aliyun", uploader: "aliyun", aliyun: ALIYUN, smms: { token: "x" } }, settings: {} });
    expect(await readPicgo(file)).toEqual({ host: HOST, accessKeySecret: "secret-test" });
  });

  it("C-3 没有 picBed.aliyun 时取 uploader.aliyun 里 defaultId 指的那一份", async () => {
    const config = {
      picBed: { current: "smms" },
      uploader: { aliyun: { configList: [{ ...ALIYUN, _id: "id-0", bucket: "other" }, ALIYUN], defaultId: "id-1" } },
    };
    expect((await readPicgo(await configFile(config))).host).toEqual(HOST);
    expect(picgoAliyun({ uploader: { aliyun: { configList: [ALIYUN], defaultId: "没有这个" } } })).toBeNull();
  });

  it("C-3 有的项没填：留空，不报错", async () => {
    const file = await configFile({ picBed: { aliyun: { accessKeyId: "LTAI", bucket: "b" } } });
    expect(await readPicgo(file)).toEqual({
      host: { provider: "aliyun-oss", accessKeyId: "LTAI", bucket: "b", region: "", path: "", domain: "" },
      accessKeySecret: "",
    });
  });

  it("C-3 没装 PicGo、没配阿里云、文件不是 JSON 时报 not_found，写明原因", async () => {
    const missing = path.join(await tempDir("picgo"), "data.json");
    await expect(readPicgo(missing)).rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("是不是没装 PicGo") });
    for (const config of [{}, { picBed: { current: "smms" } }, { uploader: { aliyun: {} } }, [], null]) {
      await expect(readPicgo(await configFile(JSON.stringify(config)))).rejects.toMatchObject({ code: "not_found", message: "PicGo 里没配阿里云 OSS" });
    }
    await expect(readPicgo(await configFile("{ 坏了"))).rejects.toMatchObject({ code: "not_found", message: expect.stringContaining("不是合法的 JSON") });
  });
});
