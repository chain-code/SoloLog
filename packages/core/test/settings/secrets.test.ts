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

describe("密钥（X-5，docs/architecture.md 3.7 节）", () => {
  it("X-5 以前版本存过的、现在没用了的密钥清掉，认识的留着；没有多余的不动文件", async () => {
    const dataDir = await tempDir("data");
    const file = path.join(dataDir, "secrets.json");
    await fs.writeFile(file, JSON.stringify({ anthropic: "eA==", voyage: "eQ==", demo: "eg==" }));
    const store = new SecretStore(dataDir, fakeCipher());
    await store.prune(["demo"]);
    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ demo: "eg==" });
    const before = (await fs.stat(file)).mtimeMs;
    await store.prune(["demo"]);
    expect((await fs.stat(file)).mtimeMs).toBe(before);
    await fs.rm(file);
    await store.prune(["demo"]);
    await expect(fs.stat(file)).rejects.toThrow();
  });

  it("X-5 加密后存进 secrets.json，文件里没有明文；能解出来；可以清除", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher());
    expect(await store.get("demo")).toBeNull();
    await store.set("demo", "  sk-secret  ");
    const raw = await fs.readFile(path.join(dataDir, "secrets.json"), "utf8");
    expect(raw).not.toContain("sk-secret");
    expect(await store.get("demo")).toBe("sk-secret");
    expect(await new SecretStore(dataDir, fakeCipher()).get("demo")).toBe("sk-secret");
    await store.clear("demo");
    expect(await store.get("demo")).toBeNull();
  });

  it("X-5 没有系统加密时不保存，说明原因；解不开时当作没填", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher(false));
    expect(store.unavailableReason()).toContain("系统加密");
    await expect(store.set("demo", "sk")).rejects.toThrow(AppError);
    expect(new SecretStore(dataDir, undefined).unavailableReason()).toBeTruthy();
    await expect(new SecretStore(dataDir, fakeCipher()).set("demo", "   ")).rejects.toThrow("密钥不能为空");
    await fs.writeFile(path.join(dataDir, "secrets.json"), JSON.stringify({ demo: Buffer.from("garbage").toString("base64") }));
    expect(await new SecretStore(dataDir, fakeCipher()).get("demo")).toBeNull();
  });

  it("X-5 同时改密钥按顺序来，不会互相覆盖", async () => {
    const dataDir = await tempDir("data");
    const store = new SecretStore(dataDir, fakeCipher());
    await Promise.all([store.set("demo", "a"), store.clear("demo"), store.set("demo", "b")]);
    expect(await store.get("demo")).toBe("b");
  });
});
