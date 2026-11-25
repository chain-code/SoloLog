import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkVault } from "../../src/settings/vaultCheck.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

describe("K-1 内容仓库的检查", () => {
  it("K-1 有 docs 目录和 _index.md 才合格", async () => {
    const vault = await makeVault();
    expect(await checkVault(vault)).toEqual({ ok: true, path: await fs.realpath(vault), problems: [] });
  });

  it("K-1 说明缺什么", async () => {
    expect((await checkVault("")).problems).toEqual(["还没有设置内容仓库"]);
    expect((await checkVault("relative/dir")).ok).toBe(false);

    const empty = await tempDir("empty");
    expect((await checkVault(empty)).problems).toEqual(["里面没有 docs 目录", "里面没有首页文件 _index.md"]);

    const file = path.join(empty, "a.txt");
    await fs.writeFile(file, "x");
    expect((await checkVault(file)).problems[0]).toContain("这不是一个目录");
    expect((await checkVault(path.join(empty, "missing"))).problems[0]).toContain("找不到这个目录");
  });
});
