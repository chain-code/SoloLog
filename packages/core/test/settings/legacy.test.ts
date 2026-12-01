import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCore } from "../../src/context.ts";
import { silentLogger } from "../../src/logger.ts";
import { readLegacyPaths } from "../../src/settings/legacy.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

async function legacyFile(content: Record<string, string>): Promise<string> {
  const dir = await tempDir("legacy");
  const file = path.join(dir, ".sololog-paths.json");
  await fs.writeFile(file, JSON.stringify(content));
  return file;
}

describe("C-6 导入旧版设置", () => {
  it("C-6 带过来三个路径，不合格的那一项留空", async () => {
    const vault = await makeVault();
    const deploy = await tempDir("deploy");
    const file = await legacyFile({
      documentProjectPath: vault,
      chainCodeRepoPath: deploy,
      hugoProjectPath: path.join(deploy, "不存在"),
      backupRootPath: "relative/backup",
    });
    expect(await readLegacyPaths(file)).toEqual({
      vaultPath: path.resolve(vault),
      deployRepoPath: deploy,
      hugoProjectPath: "",
    });
  });

  it("C-6 内容仓库不合格时留空；旧版没在这台电脑上用过（没有数据目录）时什么都不带", async () => {
    const notVault = await tempDir("not-vault");
    expect((await readLegacyPaths(await legacyFile({ documentProjectPath: notVault })))?.vaultPath).toBe("");
    expect(await readLegacyPaths(path.join(notVault, "旧版的目录", ".sololog-paths.json"))).toBeNull();
  });

  it("C-6 旧版用过但没存过设置：和旧版一样用默认路径（~/Desktop/document）", async () => {
    const home = await tempDir("home");
    const vault = path.join(home, "Desktop", "document");
    await fs.mkdir(path.join(vault, "docs"), { recursive: true });
    await fs.writeFile(path.join(vault, "_index.md"), "首页");
    const legacyDir = await tempDir("legacy-dir");
    const paths = await readLegacyPaths(path.join(legacyDir, ".sololog-paths.json"), home);
    expect(paths).toEqual({ vaultPath: vault, deployRepoPath: "", hugoProjectPath: "" });
  });

  it("C-6 只带过来三个路径：旧版的备份目录不再用，也不建", async () => {
    const vault = await makeVault();
    const backup = path.join(await tempDir("backup"), "新的备份目录");
    const paths = await readLegacyPaths(await legacyFile({ documentProjectPath: vault, backupRootPath: backup }));
    expect(Object.keys(paths ?? {}).sort()).toEqual(["deployRepoPath", "hugoProjectPath", "vaultPath"]);
    await expect(fs.stat(backup)).rejects.toThrow();
  });

  it("C-6 第一次启动时导入，只导入一次", async () => {
    const vault = await makeVault();
    const file = await legacyFile({ documentProjectPath: vault, chainCodeRepoPath: "" });
    const dataDir = await tempDir("data");

    const first = await createCore({ dataDir, mode: "app", logger: silentLogger, legacyFile: file, watch: false, index: false });
    expect(await first.settings.importLegacyOnce()).toBe(true);
    expect(first.settings.current()).toMatchObject({ vaultPath: await fs.realpath(vault), legacyImported: true });

    // 之后改了旧版的文件也不再导入
    const other = await makeVault();
    await fs.writeFile(file, JSON.stringify({ documentProjectPath: other }));
    const second = await createCore({ dataDir, mode: "app", logger: silentLogger, legacyFile: file, watch: false, index: false });
    expect(await second.settings.importLegacyOnce()).toBe(false);
    expect(second.settings.current().vaultPath).toBe(await fs.realpath(vault));
  });

  it("C-6 已经设置了内容仓库时不导入", async () => {
    const mine = await makeVault();
    const legacy = await makeVault();
    const file = await legacyFile({ documentProjectPath: legacy });
    const core = await createCore({ dataDir: await tempDir("data"), mode: "app", logger: silentLogger, legacyFile: file, watch: false, index: false });
    await core.settings.save({ vaultPath: mine });
    expect(await core.settings.importLegacyOnce()).toBe(false);
    expect(core.settings.current().vaultPath).toBe(await fs.realpath(mine));
  });
});
