import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { unavailableAi, type AiFactory } from "../src/ai/backend.ts";
import { createCore } from "../src/context.ts";
import { silentLogger } from "../src/logger.ts";
import { cleanupTempDirs, makeVault, tempDir } from "./helpers.ts";

afterEach(cleanupTempDirs);

async function newCore() {
  return createCore({ dataDir: await tempDir("data"), mode: "test", logger: silentLogger });
}

describe("core 的装配", () => {
  it("AI-01 AI-02 助手材料只提供列表、详情和按版本编辑，拿不到整库删除、恢复或归档命令", async () => {
    let operations:string[] = [];
    const core = await createCore({
      dataDir:await tempDir("assistant-scope"), mode:"test", logger:silentLogger,
      ai: deps => {
        operations = Object.keys(deps.materials!.library);
        return unavailableAi(deps);
      },
    });
    try {
      expect(operations.sort()).toEqual(["detail","list","update"]);
    } finally {
      await core.close();
    }
  });

  it("WS-01 A-5 整理建议按操作开始时的资料源读树，切库后不会串用当前目录缓存", async () => {
    const first = await makeVault({"docs/a.md":"---\ntitle: 甲\n---\n"});
    const second = await makeVault({"docs/b.md":"---\ntitle: 乙\n---\n"});
    let tree!: Parameters<AiFactory>[0]["tree"];
    const core = await createCore({
      dataDir:await tempDir("binding"), mode:"test", logger:silentLogger,
      ai: deps => { tree = deps.tree; return unavailableAi(deps); },
    });
    try {
      await core.settings.save({vaultPath:first});
      const root = (await core.settings.view()).settings.vaultPath;
      expect(await tree(root)).toEqual(await core.vault.tree());
      await core.settings.save({vaultPath:second});
      expect((await core.vault.tree()).map(node=>node.title)).toEqual(["乙"]);
      expect((await tree(root)).map(node=>node.title)).toEqual(["甲"]);
      expect((await core.vault.tree()).map(node=>node.title)).toEqual(["乙"]);
    } finally {
      await core.close();
    }
  });

  it("K-2 还没有内容仓库时，状态说明原因，读文章报 not_configured", async () => {
    const core = await newCore();
    expect((await core.settings.view()).vault).toMatchObject({ ok: false, problems: ["还没有设置内容仓库"] });
    await expect(core.vault.tree()).rejects.toMatchObject({ code: "not_configured" });
    await expect(core.vault.readDoc("")).rejects.toMatchObject({ code: "not_configured" });
  });

  it("C-1 内容仓库不合格时报原因，不保存", async () => {
    const core = await newCore();
    const notVault = await tempDir("not-vault");
    await expect(core.settings.save({ vaultPath: notVault })).rejects.toMatchObject({ code: "bad_request" });
    expect((await core.settings.view()).settings.vaultPath).toBe("");
  });

  it("C-1、C-7 保存内容仓库和知识库名称", async () => {
    const core = await newCore();
    const vault = await makeVault();
    const view = await core.settings.save({ vaultPath: vault, vaultName: "我的知识库" });
    expect(view.vault.ok).toBe(true);
    expect(view.settings).toMatchObject({ vaultPath: await fs.realpath(vault), vaultName: "我的知识库" });
  });

  it("K-5 目录树常驻内存，refresh 时重新扫描；换了仓库就换树", async () => {
    const core = await newCore();
    const vault = await makeVault({ "docs/a.md": "---\ntitle: 甲\n---\n" });
    await core.settings.save({ vaultPath: vault });
    expect((await core.vault.tree()).map((node) => node.title)).toEqual(["甲"]);

    await fs.writeFile(path.join(vault, "docs", "b.md"), "---\ntitle: 乙\n---\n");
    expect((await core.vault.tree()).map((node) => node.title)).toEqual(["甲"]);
    expect((await core.vault.tree(true)).map((node) => node.title)).toEqual(["乙", "甲"]);

    const other = await makeVault({ "docs/c.md": "---\ntitle: 丙\n---\n" });
    await core.settings.save({ vaultPath: other });
    expect((await core.vault.tree()).map((node) => node.title)).toEqual(["丙"]);
  });

  it("R-9 记下上次打开的，每个仓库各记各的", async () => {
    const core = await newCore();
    const first = await makeVault();
    const second = await makeVault();
    await core.settings.save({ vaultPath: first });
    expect(await core.state.get()).toEqual({ lastOpened: null });
    await core.state.opened("a.md");
    await core.state.opened("b.md");
    expect(await core.state.get()).toEqual({ lastOpened: "b.md" });
    await expect(core.state.opened("")).rejects.toMatchObject({ code: "bad_request" });
    expect(await core.state.get()).toEqual({ lastOpened: "b.md" });

    await core.settings.save({ vaultPath: second });
    expect(await core.state.get()).toEqual({ lastOpened: null });
  });

  it("R-2 资源经 core 解析，只认当前仓库", async () => {
    const core = await newCore();
    const vault = await makeVault({ "docs/a/assets/x.png": "png" });
    await core.settings.save({ vaultPath: vault });
    const asset = await core.vault.resolveAsset("docs/a/assets/x.png");
    expect(asset.contentType).toBe("image/png");
    expect(asset.file).toBe(await fs.realpath(path.join(vault, "docs", "a", "assets", "x.png")));
  });
});
