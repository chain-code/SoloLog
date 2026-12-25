import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultSettings } from "../../src/contract/settings.ts";
import { silentLogger } from "../../src/logger.ts";
import { SettingsStore } from "../../src/settings/store.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

describe("设置文件", () => {
  it("没有设置文件时用默认值", async () => {
    const store = await SettingsStore.load(await tempDir("settings"), silentLogger);
    expect(store.value).toEqual(defaultSettings());
    expect(store.value).toMatchObject({ vaultName: "Soulmate", buildCommand: "hugo" });
  });

  it("缺的项、类型不对的项换成默认值，其余保留，认不出的项丢掉", async () => {
    const dir = await tempDir("settings");
    await fs.writeFile(
      path.join(dir, "settings.json"),
      JSON.stringify({ vaultPath: "D:/vault", vaultName: 42, imageHost: { bucket: "pics", region: 1, provider: "qiniu" }, extra: 1, articleTemplate: "模板", inboxDir: "收件", legacyImported: true }),
    );
    const value = (await SettingsStore.load(dir, silentLogger)).value;
    expect(value.vaultPath).toBe("D:/vault");
    expect(value.vaultName).toBe("Soulmate");
    expect(value.imageHost).toEqual({ provider: "aliyun-oss", accessKeyId: "", bucket: "pics", region: "oss-cn-hangzhou", path: "", domain: "" });
    for (const key of ["extra", "articleTemplate", "inboxDir", "legacyImported"]) expect(value).not.toHaveProperty(key);
  });

  it("C-3 以前插图片的设置（image：策略、图片目录、上传命令）读到就丢掉，下次保存时不再写", async () => {
    const dir = await tempDir("settings");
    const old = { vaultPath: "D:/vault", image: { policy: "command", dir: "assets", uploadCommand: "picgo upload" } };
    await fs.writeFile(path.join(dir, "settings.json"), JSON.stringify(old));
    const store = await SettingsStore.load(dir, silentLogger);
    expect(store.value).not.toHaveProperty("image");
    expect(store.value.imageHost).toEqual(defaultSettings().imageHost);
    await store.update({ vaultName: "我的知识库" });
    const saved = JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")) as Record<string, unknown>;
    expect(saved).not.toHaveProperty("image");
    expect(saved).toMatchObject({ vaultPath: "D:/vault", vaultName: "我的知识库", imageHost: { provider: "aliyun-oss", region: "oss-cn-hangzhou" } });
  });

  it("设置文件坏了：另存一份，这次用默认值", async () => {
    const dir = await tempDir("settings");
    await fs.writeFile(path.join(dir, "settings.json"), "{ 不是 json");
    const store = await SettingsStore.load(dir, silentLogger);
    expect(store.value).toEqual(defaultSettings());
    const files = await fs.readdir(dir);
    expect(files.some((name) => name.startsWith("settings.broken-"))).toBe(true);
  });

  it("保存后再读出来一样", async () => {
    const dir = await tempDir("settings");
    const store = await SettingsStore.load(dir, silentLogger);
    await store.update({ vaultName: "我的知识库" });
    const reloaded = await SettingsStore.load(dir, silentLogger);
    expect(reloaded.value.vaultName).toBe("我的知识库");
    expect(JSON.parse(await fs.readFile(path.join(dir, "settings.json"), "utf8")).vaultName).toBe("我的知识库");
  });
});
