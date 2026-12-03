import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GUIDE_FILE, readGuide } from "../../src/vault/guide.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

describe("知识库约定（K-6，docs/architecture.md 2.2 节）", () => {
  it("K-6 读 .harness/agent-protocol/working-agreement.md 的正文：去掉 BOM 和首尾空白；每次现读，改了马上读到新的", async () => {
    const vault = await makeVault({ [GUIDE_FILE]: "﻿\n# 知识库约定\n\n目录按主题分两层。\n\n" });
    expect(await readGuide(vault)).toBe("# 知识库约定\n\n目录按主题分两层。");
    await writeFiles(vault, { [GUIDE_FILE]: "改过的约定" });
    expect(await readGuide(vault)).toBe("改过的约定");
  });

  it("K-6 没有约定、文件是空的、路径是个目录时是 null", async () => {
    expect(await readGuide(await makeVault())).toBeNull();
    expect(await readGuide(await makeVault({ [GUIDE_FILE]: " \n" }))).toBeNull();
    const folder = await makeVault();
    await fs.mkdir(path.join(folder, ...GUIDE_FILE.split("/")), { recursive: true });
    expect(await readGuide(folder)).toBeNull();
  });

  it("K-6 .harness 是指到仓库外面的链接时当作没有约定，不读外面的文件", async () => {
    const outside = await tempDir("outside");
    await writeFiles(outside, { "agent-protocol/working-agreement.md": "外面的文件" });
    const vault = await makeVault();
    await fs.symlink(outside, path.join(vault, ".harness"), process.platform === "win32" ? "junction" : "dir");
    expect(await readGuide(vault)).toBeNull();
  });
});
