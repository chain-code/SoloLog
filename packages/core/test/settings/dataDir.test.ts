import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveDataDir } from "../../src/settings/dataDir.ts";

describe("应用数据目录", () => {
  it("Windows 在 %APPDATA%\\SoloLog，开发模式是 SoloLog-dev", () => {
    const env = { APPDATA: "C:\\Users\\me\\AppData\\Roaming" };
    expect(resolveDataDir({ platform: "win32", env })).toBe("C:\\Users\\me\\AppData\\Roaming\\SoloLog");
    expect(resolveDataDir({ platform: "win32", env, dev: true })).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\SoloLog-dev",
    );
  });

  it("macOS 在 ~/Library/Application Support/SoloLog", () => {
    expect(resolveDataDir({ platform: "darwin", env: {}, home: "/Users/me" })).toBe(
      "/Users/me/Library/Application Support/SoloLog",
    );
  });

  it("环境变量 SOLOLOG_DATA_DIR 优先", () => {
    const override = path.resolve("custom-data");
    expect(resolveDataDir({ env: { SOLOLOG_DATA_DIR: override }, dev: true })).toBe(override);
  });
});
