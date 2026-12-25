import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sha256Hex } from "../../src/util/hash.ts";
import { commit, recover } from "../../src/vault/transaction.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

async function fixture() {
  const id = randomUUID();
  const source = randomUUID();
  const origin = `inbox/${id}/draft.json`;
  const root = await makeVault({ [origin]: "原件" });
  const journal = path.join(await tempDir("pending"), "local.json");
  const files = new WorkspaceFiles(root, () => {});
  const entries = [
    { key: "docs/文件.md", data: "应写入" },
    { key: `.solobase/archive/${id}.json`, data: "回执" },
  ];
  const execute = () => commit(files, journal, source, id, entries, [{ key: origin, digest: sha256Hex("原件") }]);
  const retry = () => recover(files, journal, source);
  return { root, origin, source, files, journal, entries, execute, retry };
}

it("IN-02 写了一半就失锁，恢复只撤回本次写入，稿件仍可继续归档", async () => {
  const { files, journal, source, retry, origin, entries, execute } = await fixture();
  const create = files.create.bind(files);
  vi.spyOn(files, "create").mockImplementationOnce(create).mockRejectedValueOnce(new Error("失锁"));
  await expect(execute()).rejects.toThrow("失锁");
  expect(await fs.readFile(journal, "utf8")).not.toContain("原件");
  await expect(recover(files, journal, randomUUID())).rejects.toThrow("资料源");
  expect(await retry()).toBe(true);
  expect(await files.bytes(entries[0].key)).toBeUndefined();
  expect((await files.bytes(origin))?.toString()).toBe("原件");
  await execute();
  expect(await recover(files, journal, source)).toBe(false);
  expect(await files.bytes(origin)).toBeUndefined();
});

it("IN-02 归档完成后清稿失败，只补收尾，不生成第二份", async () => {
  const { files, retry, origin, entries, execute } = await fixture();
  vi.spyOn(files, "remove").mockRejectedValueOnce(new Error("占用"));
  await expect(execute()).rejects.toThrow("占用");
  expect(await retry()).toBe(true);
  expect(await files.bytes(origin)).toBeUndefined();
  for (const item of entries) expect((await files.bytes(item.key))?.toString()).toBe(item.data);
  expect(await retry()).toBe(false);
});

it("IN-02 同摘要的外来文件恰好抢先落地，恢复没有归属证明时不能删", async () => {
  const { root, files, retry, entries, origin, execute } = await fixture();
  vi.spyOn(files, "create").mockImplementationOnce(async (key, data) => {
    await fs.writeFile(path.join(root, key), data);
    throw new Error("目标被抢占");
  });
  await expect(execute()).rejects.toThrow("抢占");
  await expect(retry()).rejects.toMatchObject({ code: "conflict" });
  expect((await files.bytes(entries[0].key))?.toString()).toBe(entries[0].data);
  expect(await files.bytes(origin)).toBeDefined();
});

it.each(["目标", "原件"])("IN-02 中断后%s被外部改过，两边都要保留", async target => {
  const { root, files, retry, entries, origin, execute } = await fixture();
  vi.spyOn(files, "remove").mockRejectedValueOnce(new Error("占用"));
  await expect(execute()).rejects.toThrow("占用");
  await fs.writeFile(path.join(root, target === "目标" ? entries[0].key : origin), "新内容");
  await expect(retry()).rejects.toMatchObject({ code: "conflict" });
  expect(await files.bytes(entries[0].key)).toBeDefined();
  expect(await files.bytes(origin)).toBeDefined();
});

it("K-3 LINK-01 只在实际写入后失效，重名、写入失败和摘要冲突均保留原件", async () => {
  const {files,origin} = await fixture();
  const change = vi.fn();
  files.onChange = change;
  await expect(files.create(origin,"覆盖")).rejects.toMatchObject({code:"conflict"});
  const key = "bookmarks/示例.json";
  const denied = new Error("目录已锁定");
  const link = vi.spyOn(fs,"link").mockRejectedValueOnce(denied);
  try {
    await expect(files.create(key,"第一次")).rejects.toBe(denied);
  } finally {
    link.mockRestore();
  }
  expect(change).not.toHaveBeenCalled();
  await files.create(key,"新增");
  await files.write(key,"修改");
  await expect(files.remove(key,sha256Hex("新增"))).rejects.toMatchObject({code:"conflict"});
  expect((await files.bytes(key))?.toString()).toBe("修改");
  await files.remove(key,sha256Hex("修改"));
  expect(change.mock.calls).toEqual([[key],[key],[key]]);
  const other = new WorkspaceFiles(files.root,() => {});
  await other.write(origin,"外部写入");
  expect(change).toHaveBeenCalledTimes(3);
});
