import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { History } from "../../src/library/history/service.ts";
import { pkgDir, pkgMeta } from "../../src/library/catalog/packages.ts";
import type { Copy } from "../../src/library/snapshots.ts";
import { fileInfo, WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault } from "../helpers.ts";

afterEach(cleanupTempDirs);

const id = randomUUID();
const dir = pkgDir("tool", id);
const original = dir + "/bin/view.exe";
const manifest = pkgMeta("tool", id);

function snapshot(note: string, value: number): Copy {
  const bytes = Buffer.from([0, value]);
  const definition = Buffer.from("title: 阅读器");
  const files = [fileInfo("tool.yaml", "定义", definition), fileInfo("bin/view.exe", "程序", bytes)];
  const data = new Map([[manifest, Buffer.from(JSON.stringify({ note }))], [dir + "/tool.yaml", definition], [original, bytes]]);
  const tool = { kind: "file" as const, purpose: "阅读", platform: "Windows", version: "", usage: "", output: "", url: "" };
  return { data, item: { type: "tool", id, title: "阅读器", note, version: note, folder: "", path: "阅读器",
    private: true, inherited: false, description: tool.purpose, tool, files,
    dependencies: [], missing: [], fileNames: files.map(file => file.path) } };
}

it("HIST-01 连续改备注保留每版清单，写入或读出的缓冲区不能改坏历史附件", async () => {
  const history = new History();
  const files = new WorkspaceFiles(await makeVault(), () => {});
  const source = randomUUID();
  const first = snapshot("初稿", 1);
  history.remember(files.root, first, source);
  history.remember(files.root, snapshot("定稿", 1), source);
  first.data.get(original)?.fill(4);
  first.item.note = "写入后改动";
  const entries = await history.list(files, first.item);
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({ source: "session", label: "修改前 · 阅读器" });
  const read = (index: number) => history.selected(files, first.item, entries[index].id);
  const selected = await read(0);
  selected.item.note = "预览时改动";
  selected.data.get(original)?.fill(5);
  selected.data.clear();
  for (const [index, note] of ["定稿", "初稿"].entries()) {
    const copy = await read(index);
    expect(copy.item.note).toBe(note);
    expect(copy.data.get(manifest)?.toString()).toBe(JSON.stringify({ note }));
    expect(copy.data.get(original)).toEqual(Buffer.from([0, 1]));
  }
});

it("HIST-01 同大小替换后仍能取回两份原件，损坏版本和另一仓库不可见", async () => {
  const history = new History();
  const files = new WorkspaceFiles(await makeVault(), () => {});
  const other = new WorkspaceFiles(await makeVault(), () => {});
  const source = randomUUID();
  const first = snapshot("初稿", 1);
  const damaged = snapshot("损坏", 3);
  damaged.item.damaged = [{ path: "bin/view.exe" }];
  history.remember(files.root, first, source);
  history.remember(files.root, snapshot("替换", 2), source);
  history.remember(files.root, damaged, source);
  history.remember(other.root, snapshot("另一库", 1), randomUUID());
  const entries = await history.list(files, first.item);
  expect(entries).toHaveLength(2);
  for (const [index, value] of [2, 1].entries()) {
    const copy = await history.selected(files, first.item, entries[index].id);
    expect(copy.data.get(original)).toEqual(Buffer.from([0, value]));
  }
  await expect(history.selected(other, first.item, entries[0].id)).rejects.toThrow("所选版本已失效");
});
