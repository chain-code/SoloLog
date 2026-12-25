import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { clearReceipt, readReceipt, reconcile, record, type Receipt } from "../../src/publish/receipt.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const receipt: Receipt = {
  version: 1, plan: "publish-a", target: "approved", base: "before", digest: "files", step: "committed", commit: "after",
};

it("PUB-02 重启只按真实工作树、远端和同一目标核对回执", () => {
  const check = (value: Receipt | null, local = "after", remote = "before", files = "files") =>
    reconcile(value, "approved", local, remote, files);
  expect(check(null, "before")).toBeUndefined();
  expect(() => check(null)).toThrow("远端");
  expect(check(receipt)).toContain("待推");
  expect(check(receipt, "after", "after")).toContain("已推送");
  expect(() => check({ ...receipt, target: "other" })).toThrow("目标");
  expect(() => check(receipt, "other")).toThrow("本地提交");
  expect(() => check(receipt, "after", "before", "other")).toThrow("本地提交");
  expect(() => check(receipt, "after", "other")).toThrow("部署远端");
  expect(() => check({ ...receipt, step: "verified" })).toThrow("部署远端");
  const staged: Receipt = { ...receipt, commit: "", step: "staged" };
  expect(check(staged)).toContain("待推");
  expect(check(staged, "before")).toContain("已写入");
  expect(check(staged, "before", "before", "untouched")).toBeUndefined();
  expect(() => check(staged, "")).toThrow("本地提交");
  expect(() => check(staged, "before", "other")).toThrow("部署远端");
  expect(() => check(receipt, "before")).toThrow("本地提交");
  expect(() => check({ ...staged, step: "transfer" })).toThrow("本地提交");
});

it("PUB-02 旧任务不能覆盖、清除新回执，损坏记录不能当成空记录", async () => {
  const file = path.join(await tempDir(), "pending.json");
  await record(file, null, receipt);
  await clearReceipt(file, receipt.plan);
  expect(await readReceipt(file)).toEqual(receipt);
  const current: Receipt = { ...receipt, step: "verified", plan: "publish-b" };
  await record(file, receipt, current);
  await expect(record(file, receipt, receipt)).rejects.toThrow("回执已变化");
  await clearReceipt(file, receipt.plan);
  expect(await readReceipt(file)).toEqual(current);
  await clearReceipt(file, current.plan);
  await clearReceipt(file, current.plan);
  expect(await readReceipt(file)).toBeNull();
  await writeFile(file, "broken");
  await expect(readReceipt(file)).rejects.toThrow("回执无法读取");
});

it("PUB-02 本机回执不能由目录联接指向部署区", async () => {
  const root = path.join(await tempDir(), "publish");
  const outside = await tempDir();
  await symlink(outside, root, "junction");
  await expect(record(path.join(root, "pending.json"), null, receipt)).rejects.toThrow("回执");
  expect(await readReceipt(path.join(outside, "pending.json"))).toBeNull();
});
