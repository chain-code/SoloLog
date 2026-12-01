import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultSettings, type Settings } from "../../src/contract/settings.ts";
import type { VaultContext } from "../../src/vault/docs.ts";
import { ensureInbox } from "../../src/vault/inbox.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

async function setup(settings: Partial<Settings> = {}) {
  const vaultRoot = await makeVault();
  const context: VaultContext = { vaultRoot, settings: { ...defaultSettings(), ...settings }, watcher: null, platform: {} };
  return { vaultRoot, context, read: (relative: string) => fs.readFile(path.join(vaultRoot, "docs", ...relative.split("/")), "utf8") };
}

describe("C-5 收集箱", () => {
  it("C-5 第一次用到时建好，目录页标题「收集箱」、私有；已有就不动", async () => {
    const { context, read } = await setup();
    expect(await ensureInbox(context)).toBe("收集箱");
    expect(await read("收集箱/_index.md")).toBe('---\ntitle: "收集箱"\nweight: 1\ndraft: true\n---\n');
    await fs.writeFile(path.join(context.vaultRoot, "docs", "收集箱", "_index.md"), "---\ntitle: 我改过的\n---\n");
    await ensureInbox(context);
    expect(await read("收集箱/_index.md")).toBe("---\ntitle: 我改过的\n---\n");
  });

  it("C-5 可以改成别的目录；跑到 docs 外面的不行", async () => {
    const { context } = await setup({ inboxDir: "notes/inbox" });
    expect(await ensureInbox(context)).toBe("notes/inbox");
    context.settings.inboxDir = "../外面";
    await expect(ensureInbox(context)).rejects.toMatchObject({ code: "bad_request" });
  });

  it("X-2 设成好几级时，新建的每一级都带目录页（中间那级公开、收集箱那级私有）", async () => {
    const { context, read } = await setup({ inboxDir: "笔记/收集箱" });
    expect(await ensureInbox(context)).toBe("笔记/收集箱");
    expect(await read("笔记/_index.md")).toBe('---\ntitle: "笔记"\nweight: 1\n---\n');
    expect(await read("笔记/收集箱/_index.md")).toContain("draft: true");
  });

  it("通用规则 4 中间一级是指到外面的链接：不建，外面也不会多出目录", async () => {
    const outside = await tempDir("outside");
    const { context } = await setup({ inboxDir: "ext/新收集箱" });
    try {
      await fs.symlink(outside, path.join(context.vaultRoot, "docs", "ext"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      return;
    }
    await expect(ensureInbox(context)).rejects.toMatchObject({ code: "bad_request" });
    expect(await fs.readdir(outside)).toEqual([]);
  });
});
