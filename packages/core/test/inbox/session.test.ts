import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCore } from "../../src/context.ts";
import { silentLogger } from "../../src/logger.ts";
import { vaultId } from "../../src/settings/state.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { vaultLockBase } from "../../src/util/vaultLock.ts";
import { initFormat } from "../../src/vault/format.ts";
import { VaultSession } from "../../src/vault/session.ts";
import { commit } from "../../src/vault/transaction.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

it("IN-02 同名目标被抢先写入时报告冲突，不覆盖、不遗留暂存件", async () => {
  const root = await makeVault({ "docs/目标.md": "他人先写" });
  const files = new WorkspaceFiles(root, () => {});
  await expect(files.create("docs/目标.md", "本次写入")).rejects.toMatchObject({ code: "conflict" });
  expect((await files.bytes("docs/目标.md"))?.toString()).toBe("他人先写");
  expect(await fs.readdir(path.join(root, "docs"))).toEqual(["目标.md"]);
});

it("IN-02 MCP 与缓存树均不得暴露半成品，桌面重开先回收本次未完成的文章", async () => {
  const id = randomUUID();
  const key = `inbox/${id}/draft.json`;
  const root = await makeVault({ [key]: "原件", "docs/工具/_index.md": "目录" });
  const sourceId = await initFormat(root, () => {});
  const dataDir = await tempDir("recover");
  const mcp = await createCore({ dataDir, mode: "mcp", vaultPath: root, index: false, watch: false, logger: silentLogger });
  await mcp.vault.tree();
  const journal = vaultLockBase(await vaultId(root)) + ".archive.json";
  const files = new WorkspaceFiles(root, () => {});
  const target = { key: "docs/工具/在途.md", data: "待核实" };
  const receipt = { key: `.solobase/archive/${id}.json`, data: "中断" };
  const create = files.create.bind(files);
  vi.spyOn(files, "create").mockImplementationOnce(create).mockRejectedValueOnce(new Error("中断"));
  try {
    await expect(commit(files, journal, sourceId, id, [target, receipt], [{ key, digest: sha256Hex("原件") }])).rejects.toThrow("中断");
    await expect(mcp.workspace.list()).rejects.toMatchObject({ code: "bad_request" });
    await expect(mcp.vault.tree()).rejects.toMatchObject({ code: "busy" });
    await expect(mcp.vault.readDoc("工具/在途.md")).rejects.toMatchObject({ code: "busy" });
    await expect(mcp.search.fulltext("待核实")).rejects.toMatchObject({ code: "busy" });
    expect(await files.bytes(target.key)).toBeDefined();
    const app = await createCore({ dataDir, mode: "test", vaultPath: root, index: true, logger: silentLogger });
    try {
      expect(await files.bytes(target.key)).toBeUndefined();
      expect((await files.bytes(key))?.toString()).toBe("原件");
      expect((await app.vault.tree())[0].children ?? []).toEqual([]);
    } finally {
      await app.close();
    }
  } finally {
    await mcp.close();
    await fs.rm(journal, { force: true });
  }
});

it("IN-02 绑定切换时排队的操作不能在新会话执行", async () => {
  const root = await makeVault();
  const session = new VaultSession(silentLogger, false, () => {});
  const read = vi.fn(async () => "不应返回");
  const previous = session.access(root, undefined, read);
  session.reset();
  await expect(previous).rejects.toMatchObject({ code: "cancelled" });
  expect(read).not.toHaveBeenCalled();
  expect(await fs.readdir(path.join(root, "docs"))).toEqual([]);
});
