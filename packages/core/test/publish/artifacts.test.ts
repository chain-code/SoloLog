import { link, mkdir, readFile, symlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { JobContext } from "../../src/jobs/runner.ts";
import { artifacts, digest, transfer, verifyFiles } from "../../src/publish/artifacts.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

const job = () => ({ log: vi.fn(), checkCancelled: vi.fn() }) as unknown as JobContext;

it("PUB-02 逐项记录核准增删，已存在目录可复用，核对字节、对象及原样保留项", async () => {
  const root = await tempDir();
  const output = await tempDir();
  const previous = { "index.html": "旧", "delete.txt": "撤下", CNAME: "原样" };
  const after = { "index.html": "test content\n", "img/a": "A", "img/b": "B", CNAME: "原样" };
  await writeFiles(root, { ...previous, ".git/info": "不是产物" });
  await writeFiles(output, after);
  const { files } = await artifacts(root, "sha1", true);
  await expect(artifacts(root, "sha1")).rejects.toThrow("路径不安全，请核对 .git");
  expect(files).toEqual({ "index.html": sha256Hex("旧"), "delete.txt": sha256Hex("撤下"), CNAME: sha256Hex("原样") });
  const current = await artifacts(output, "sha1");
  expect(current.objects.get("index.html")).toBe("d670460b4b4aece5915caf5c68d12f560a9fe3e4");
  const pending = job();
  await transfer(pending, root, files, output, current.files);
  expect(pending.checkCancelled).toHaveBeenCalledTimes(4);
  expect(pending.log).toHaveBeenCalledWith("info", "移除 delete.txt");
  expect(pending.log).toHaveBeenCalledWith("info", "新增 img/a");
  expect(pending.log).toHaveBeenCalledWith("info", "变更 index.html");
  const deployed = await artifacts(root, "sha1", true);
  verifyFiles(current.files, deployed.files, "部署工作树");
  expect(digest(current.files)).toBe(digest(Object.fromEntries(Object.entries(deployed.files).reverse())));
  expect(deployed.objects).toEqual(current.objects);
});

it("PUB-02 核验后替换的旧文件不删，替换的新文件不入库；不在原产物目录建文件", async () => {
  const root = await tempDir();
  const output = await tempDir();
  await writeFiles(root, { "index.html": "手工" });
  const files = { "index.html": sha256Hex("核准") };
  await expect(transfer(job(), root, files, output, {})).rejects.toThrow("部署产物已变化，请重新核对 index.html");
  await expect(transfer(job(), root, {}, output, { "lost/img": "abc" })).rejects.toThrow();
  await mkdir(path.join(output, "lost"));
  await writeFiles(output, { "index.html": "修改过" });
  await expect(transfer(job(), root, files, output, files)).resolves.toBeUndefined();
  await expect(transfer(job(), root, {}, output, files)).rejects.toThrow("部署产物已变化");
  expect(await readFile(path.join(root, "index.html"), "utf8")).toBe("手工");
});

it("PUB-02 不接收部署根外的硬链接、目录联接、嵌套 Git 与越界名", async () => {
  const outside = await tempDir();
  const linked = await tempDir();
  await writeFiles(outside, { key: "私有" });
  await link(path.join(outside, "key"), path.join(linked, "hard"));
  await expect(artifacts(linked, "sha1")).rejects.toThrow("独立普通文件，请核对 " + path.join(linked, "hard"));
  const root = await tempDir();
  const junction = path.join(root, "alias");
  await symlink(outside, junction, "junction");
  await expect(artifacts(root, "sha1")).rejects.toThrow("独立普通文件");
  await expect(artifacts(junction, "sha1")).rejects.toThrow("不能是链接");
  const output = await tempDir();
  await writeFiles(output, { "alias/key": "x" });
  const files = { "alias/key": sha256Hex("x") };
  await expect(transfer(job(), root, {}, output, files)).rejects.toThrow("部署目录已变更，请重新核对 alias/key");
  await expect(transfer(job(), junction, {}, output, files)).rejects.toThrow("部署根已变化");
  await expect(transfer(job(), root, {}, output, { "../key": "x" })).rejects.toThrow("路径不安全，请核对 ..");
  expect(await readFile(path.join(outside, "key"), "utf8")).toBe("私有");
  await writeFiles(output, { ".git/info": "x", "alias/.git/info": "y" });
  await expect(artifacts(output, "sha1")).rejects.toThrow("部署产物路径不安全，请核对 .git");
  await expect(artifacts(output, "sha1", true)).rejects.toThrow("部署产物路径不安全，请核对 .git");
});
