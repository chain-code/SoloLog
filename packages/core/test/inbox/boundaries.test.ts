import { randomUUID } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { commit, recover } from "../../src/vault/transaction.ts";
import { fileInfo, WorkspaceFiles } from "../../src/vault/workspace.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupTempDirs();
});

it("IN-02 原件已丢失，归档不能留下半份目标或过渡记录", async () => {
  const root = await makeVault();
  const files = new WorkspaceFiles(root, () => {});
  const id = randomUUID();
  const journal = path.join(await tempDir(), "journal.json");
  const target = { key: "docs/新文章.md", data: "正文" };
  const original = { key: `inbox/${id}/draft.json`, digest: sha256Hex("初稿") };
  await expect(commit(files, journal, randomUUID(), id, [target], [original])).rejects.toMatchObject({ code: "conflict" });
  expect(await files.bytes(target.key)).toBeUndefined();
  await expect(fs.stat(journal)).rejects.toMatchObject({ code: "ENOENT" });
});

it("IN-02 清稿中断后正式文章缺失，不能删除归档回执或原件", async () => {
  const id = randomUUID();
  const sourceId = randomUUID();
  const key = `inbox/${id}/draft.json`;
  const root = await makeVault({ [key]: "初稿" });
  const files = new WorkspaceFiles(root, () => {});
  const journal = path.join(await tempDir(), "journal.json");
  const target = { key: "docs/新文章.md", data: "正文" };
  const receipt = { key: `.solobase/archive/${id}.json`, data: "归档记录" };
  vi.spyOn(files, "remove").mockRejectedValueOnce(new Error("清稿中断"));
  await expect(commit(files, journal, sourceId, id, [target, receipt], [{ key, digest: sha256Hex("初稿") }])).rejects.toThrow("清稿中断");
  await fs.unlink(path.join(root, target.key));
  await expect(recover(files, journal, sourceId)).rejects.toMatchObject({ code: "conflict" });
  expect((await files.bytes(receipt.key))?.toString()).toBe(receipt.data);
  expect((await files.bytes(key))?.toString()).toBe("初稿");
  expect((await fs.stat(journal)).isFile()).toBe(true);
});

it("IN-01 盘点不建新目录，不跟随链接，不将未受管路径当作待办", async () => {
  const root = await makeVault({ "docs/原件.md": "保留" });
  const files = new WorkspaceFiles(root, () => {});
  expect(await files.bytes("inbox/草稿/draft.json")).toBeUndefined();
  expect(await fs.readdir(root)).not.toContain("inbox");
  await fs.symlink(path.join(root, "docs"), path.join(root, "inbox"), "junction");
  await fs.link(path.join(root, "docs/原件.md"), path.join(root, "docs/硬链接.md"));
  for (const key of ["assets/图.png", "skills/.hidden", "docs/con.md", "docs/硬链接.md", "inbox/原件.md"]) {
    await expect(files.bytes(key), key).rejects.toMatchObject({ code: "bad_request" });
  }
});

it("IN-01 管理目录按扩展名和有效标识盘点，隐藏文件不当作回执", async () => {
  const id = randomUUID();
  const dir = ".solobase/archive";
  const root = await makeVault({ [`${dir}/.tmp.json`]: "未完成", [`${dir}/说明.txt`]: "保留" });
  const files = new WorkspaceFiles(root, () => {});
  await files.create(`${dir}/${id}.json`, "{}");
  expect(await files.ids(dir, ".json")).toEqual([id]);
  await files.create(`${dir}/未知.json`, "{}");
  await expect(files.ids(dir, ".json")).rejects.toMatchObject({ code: "conflict" });
});

it("IN-02 附件的大小、校验值和原件必须同时匹配", async () => {
  const key = "inbox/待办/files/原件";
  const files = new WorkspaceFiles(await makeVault({ [key]: "原件" }), () => {});
  const info = fileInfo("原件", "", Buffer.from("原件"));
  await expect(files.verified(key, { ...info, size: 0 })).rejects.toMatchObject({ code: "conflict" });
  await expect(files.verified(key, { ...info, digest: sha256Hex("同长") })).rejects.toMatchObject({ code: "conflict" });
  await expect(files.verified("inbox/缺失", info)).rejects.toMatchObject({ code: "conflict" });
  expect((await files.verified(key, info)).toString()).toBe("原件");
});

it("IN-03 清理只回收空目录，保留同级文件和资料根", async () => {
  const key = "inbox/草稿/files/图片/图.png";
  const root = await makeVault({ [key]: "图", "inbox/草稿/files/a.txt": "说明" });
  const files = new WorkspaceFiles(root, () => {});
  const remove = vi.spyOn(fs, "rmdir");
  await files.remove(key, sha256Hex("图"));
  expect(await files.names("inbox/草稿/files")).toEqual(["a.txt"]);
  expect(remove).not.toHaveBeenCalledWith(path.join(root, "inbox/草稿"));
  await files.remove("inbox/草稿/files/a.txt", sha256Hex("说明"));
  expect(await fs.readdir(path.join(root, "inbox"))).toEqual([]);
});

it("RES-08 核对整包的相对路径、二进制大小及摘要，不跟随新增链接", async () => {
  const dir = "skills/" + randomUUID();
  const body = Buffer.from([0, 1, 255]);
  const name = "bin/sub/file.bin";
  const root = await makeVault({ [`${dir}/SKILL.md`]: "说明", [`${dir}/${name}`]: body });
  const files = new WorkspaceFiles(root, () => {});
  expect((await files.packageFiles(dir)).sort()).toEqual(["SKILL.md", name]);
  expect(await files.describe(`${dir}/${name}`, name, "素材")).toEqual(fileInfo(name, "素材", body));
  await fs.symlink(path.join(root, "docs"), path.join(root, dir, "link"), "junction");
  await expect(files.packageFiles(dir)).rejects.toMatchObject({ code: "bad_request" });
});

it("IN-01 补齐管理目录时失锁不能写入记录，重新取得仓锁后可更新", async () => {
  const root = await makeVault();
  const key = `.solobase/articles/${randomUUID()}.json`;
  const interrupted = new WorkspaceFiles(root, () => {
    if (existsSync(path.join(root, ".solobase"))) throw new Error("失锁");
  });
  await expect(interrupted.replace(key, { path: "甲/记录.md" })).rejects.toThrow("失锁");
  const files = new WorkspaceFiles(root, () => {});
  expect(await files.bytes(key)).toBeUndefined();
  await files.replace(key, { path: "甲/记录.md" });
  await files.replace(key, { path: "乙/记录.md" });
  expect((await files.bytes(key))?.toString().trim()).toBe(JSON.stringify({ path: "乙/记录.md" }));
});
