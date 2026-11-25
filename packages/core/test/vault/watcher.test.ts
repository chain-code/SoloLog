import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { silentLogger } from "../../src/logger.ts";
import { isIgnoredPath, type VaultChangeBatch, VaultWatcher } from "../../src/vault/watcher.ts";
import { cleanupTempDirs, makeVault } from "../helpers.ts";

const watchers: VaultWatcher[] = [];

afterEach(async () => {
  await Promise.all(watchers.splice(0).map((watcher) => watcher.close()));
  await cleanupTempDirs();
});

async function watched(files: Record<string, string>) {
  const root = await makeVault(files);
  const batches: VaultChangeBatch[] = [];
  const watcher = new VaultWatcher(root, (batch) => batches.push(batch), silentLogger);
  watchers.push(watcher);
  watcher.start();
  // 等 chokidar 起好
  await sleep(400);
  return { root, batches, watcher };
}

async function until(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("等不到");
    }
    await sleep(50);
  }
}

describe("K-3 外部改动", () => {
  it("K-3 忽略 . 开头的和原子写的临时文件", () => {
    expect(isIgnoredPath("/v/docs/.git")).toBe(true);
    expect(isIgnoredPath("/v/docs/a/.b.md.1a2b.sololog-tmp")).toBe(true);
    expect(isIgnoredPath("/v/docs/a/b.md")).toBe(false);
  });

  it("K-3 外部改了文章、改了首页：攒一批报上来（路径相对 docs/，首页是空串）", async () => {
    const { root, batches } = await watched({ "docs/a/b.md": "旧" });
    await fs.writeFile(path.join(root, "docs/a/b.md"), "外部改的");
    await fs.writeFile(path.join(root, "_index.md"), "新首页");
    await until(() => batches.some((batch) => batch.changed.length > 0));
    const changed = batches.flatMap((batch) => batch.changed);
    expect(changed).toContain("a/b.md");
    await until(() => batches.flatMap((batch) => batch.changed).includes(""));
  });

  it("K-3 应用自己写的（内容和记下的哈希一样）不报", async () => {
    const { root, batches, watcher } = await watched({ "docs/a/b.md": "旧" });
    const file = path.join(root, "docs/a/b.md");
    watcher.noteWrite(file, "自己写的");
    await fs.writeFile(file, "自己写的");
    await sleep(900);
    expect(batches.flatMap((batch) => batch.changed)).not.toContain("a/b.md");
  });

  it("K-3 删了文件报 removed；新建目录当作整体变了", async () => {
    const { root, batches } = await watched({ "docs/a/b.md": "x" });
    await fs.rm(path.join(root, "docs/a/b.md"));
    await until(() => batches.some((batch) => batch.removed.includes("a/b.md")));
    await fs.mkdir(path.join(root, "docs/新目录"));
    await until(() => batches.some((batch) => batch.bulk));
  });
});
