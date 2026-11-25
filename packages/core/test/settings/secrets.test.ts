import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contract/errors.ts";
import { type SecretCipher, SecretStore } from "../../src/settings/secrets.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

/** 假的系统加密：倒过来再加个前缀，能看出存的不是明文 */
function fakeCipher(available = true): SecretCipher {
  return {
    available: () => available,
    encrypt: (plain) => new TextEncoder().encode(`enc:${[...plain].reverse().join("")}`),
    decrypt: (bytes) => {
      const text = new TextDecoder().decode(bytes);
      if (!text.startsWith("enc:")) {
        throw new Error("解不开");
      }
      return [...text.slice(4)].reverse().join("");
    },
  };
}

describe("密钥（A-1、X-5，docs/architecture.md 7.6 节）", () => {
  it("X-5 加密后存进 secrets.json，文件里没有明文；能解出来；只报填没填；可以清除", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher());
    expect(await store.status()).toEqual({ anthropic: false, voyage: false });
    await store.set("anthropic", "  sk-ant-secret  ");
    await store.set("voyage", "pa-voyage");
    const raw = await fs.readFile(path.join(dataDir, "secrets.json"), "utf8");
    expect(raw).not.toContain("sk-ant-secret");
    expect(raw).not.toContain("pa-voyage");
    expect(await store.status()).toEqual({ anthropic: true, voyage: true });
    expect(await store.get("anthropic")).toBe("sk-ant-secret");
    await store.clear("anthropic");
    expect(await store.status()).toEqual({ anthropic: false, voyage: true });
    expect(await store.get("anthropic")).toBeNull();
    expect(await new SecretStore(dataDir, fakeCipher()).get("voyage")).toBe("pa-voyage");
  });

  it("X-5 没有系统加密时不保存，说明原因；解不开时当作没填", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher(false));
    expect(store.unavailableReason()).toContain("系统加密");
    await expect(store.set("anthropic", "sk")).rejects.toThrow(AppError);
    expect(new SecretStore(dataDir, undefined).unavailableReason()).toBeTruthy();
    await expect(new SecretStore(dataDir, fakeCipher()).set("anthropic", "   ")).rejects.toThrow("密钥不能为空");
    await fs.writeFile(path.join(dataDir, "secrets.json"), JSON.stringify({ anthropic: Buffer.from("garbage").toString("base64") }));
    expect(await new SecretStore(dataDir, fakeCipher()).get("anthropic")).toBeNull();
    // 状态也说没填（界面提示重新填，不显示「已填」却每次报没填）
    expect(await new SecretStore(dataDir, fakeCipher()).status()).toEqual({ anthropic: false, voyage: false });
  });

  it("X-5 同时改两个密钥不会互相覆盖", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher());
    await Promise.all([store.set("anthropic", "a"), store.set("voyage", "v"), store.clear("anthropic"), store.set("anthropic", "b")]);
    expect(await store.get("anthropic")).toBe("b");
    expect(await store.get("voyage")).toBe("v");
  });
});
