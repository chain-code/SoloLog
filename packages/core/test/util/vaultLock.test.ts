import { type ChildProcess, spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { silentLogger } from "../../src/logger.ts";
import { VaultLock, vaultLockBase } from "../../src/util/vaultLock.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

const HOLDER = fileURLToPath(new URL("../fixtures/hold-lock.ts", import.meta.url));
const children: ChildProcess[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
  await cleanupTempDirs();
});

/** 起一个拿着锁的子进程，等它拿到 */
async function holdInChild(base: string, holdMs: number): Promise<ChildProcess> {
  const child = spawn(process.execPath, [HOLDER, base, String(holdMs)], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes("locked")) {
        resolve();
      }
    });
    child.once("exit", (code) => reject(new Error(`拿锁的子进程退出了（${code}）`)));
  });
  return child;
}

describe("内容仓库的写锁（M-5，docs/architecture.md 3.3 节）", () => {
  it("IN-02 多文件提交不能在锁目录不可用时降级", async () => {
    const file = path.join(await tempDir("locks"), "not-a-dir");
    await fs.writeFile(file, "blocked");
    const lock = new VaultLock(path.join(file, "repo"), silentLogger);
    let ran = false;
    await expect(lock.strict(async () => { ran = true; })).rejects.toMatchObject({ code: "busy" });
    expect(ran).toBe(false);
  });

  it("M-5 另一个进程拿着锁时等它放开（真的起一个子进程）", async () => {
    const base = path.join(await tempDir("locks"), "vault-id");
    await holdInChild(base, 1_200);
    const started = performance.now();
    const ran = await new VaultLock(base, silentLogger).run(async () => performance.now());
    expect(ran - started).toBeGreaterThan(700);
  }, 20_000);

  it("M-5 拿着锁的进程被强行结束：几秒后锁算失效，照样写得进去", async () => {
    const base = path.join(await tempDir("locks"), "vault-id");
    const child = await holdInChild(base, 60_000);
    child.kill("SIGKILL");
    const started = performance.now();
    await new VaultLock(base, silentLogger).run(async () => undefined);
    expect(performance.now() - started).toBeLessThan(7_000);
  }, 20_000);

  it("锁的目录建不了时记一条日志，退回只在本进程里排队，写入照常做", async () => {
    const dir = await tempDir("locks");
    // 锁的上一级是个文件：建不了目录
    await fs.writeFile(path.join(dir, "file"), "x");
    const warnings: string[] = [];
    const lock = new VaultLock(path.join(dir, "file", "vault-id"), { ...silentLogger, warn: (message) => warnings.push(message) });
    const order: number[] = [];
    await Promise.all([
      lock.run(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        order.push(1);
      }),
      lock.run(async () => {
        order.push(2);
      }),
    ]);
    expect(order).toEqual([1, 2]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("只在本进程里排队");
  });

  it("锁按用户的主目录放（不随临时目录变），按仓库 ID 命名", () => {
    expect(vaultLockBase("abc", { platform: "win32", home: "C:\\Users\\me" })).toBe("C:\\Users\\me\\AppData\\Local\\SoloLog\\locks\\abc");
    expect(vaultLockBase("abc", { platform: "darwin", home: "/Users/me" })).toBe("/Users/me/Library/Caches/SoloLog/locks/abc");
    expect(vaultLockBase("abc", { platform: "linux", home: "/home/me" })).toBe("/home/me/.cache/SoloLog/locks/abc");
  });
});
