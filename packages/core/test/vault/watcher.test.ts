import { promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { ManagedChanges } from "../../src/vault/managedChanges.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { silentLogger } from "../../src/logger.ts";
import { isIgnoredPath, type VaultChangeBatch, VaultWatcher } from "../../src/vault/watcher.ts";
import { cleanupTempDirs, makeVault } from "../helpers.ts";

const watchers: VaultWatcher[] = [];

afterEach(async () => {
  await Promise.all(watchers.splice(0).map((watcher) => watcher.close()));
  await cleanupTempDirs();
});

async function watched(files: Record<string, string>) {
  const root = await makeVault(files);
  const batches: VaultChangeBatch[] = [];
  const watcher = new VaultWatcher(root, (batch) => batches.push(batch), silentLogger);
  watchers.push(watcher);
  watcher.start();
  // 等 chokidar 起好
  await sleep(400);
  return { root, batches, watcher };
}

async function until(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("等不到");
    }
    await sleep(50);
  }
}

describe("K-3 外部改动", () => {
  it("WS-03 新出现的待办、技能和管理记录只通知工作区，不混进文章路径", async () => {
    const { root, batches } = await watched({});
    for (const name of [".solobase", "inbox", "skills"]) {
      await fs.mkdir(path.join(root, name));
      await fs.writeFile(path.join(root, name, "file"), "test");
      await until(() => batches.some(batch => batch.workspace));
      expect(batches.flatMap(batch => batch.changed)).toEqual([]);
      expect(batches.some(batch => batch.bulk)).toBe(false);
      batches.length = 0;
    }
  });
  it("K-3 待办、正式资源、混合批次不混淆，监听状态随关闭失效", async () => {
    const { root, batches, watcher } = await watched({ "inbox/a/draft.json":"旧","bookmarks/a.json":"旧" });
    const draft = path.join(root,"inbox/a/draft.json");
    const card = path.join(root,"bookmarks/a.json");
    await fs.writeFile(draft,"暂存");
    await until(() => batches.length > 0);
    expect(batches.pop()?.scope).toBe("inbox");
    await fs.writeFile(card,"保存");
    await until(() => batches.length > 0);
    expect(batches.pop()?.scope).toBe("catalog");
    await fs.unlink(draft);
    await fs.writeFile(card,"改动");
    await until(() => batches.length > 0);
    expect(batches.pop()?.scope).toBe("both");
    expect(watcher.reliable).toBe(true);
    await watcher.close();
    expect(watcher.reliable).toBe(false);
  });
  it("K-3 回执只匹配本次写入，外改、外删和另一条待办不能被合并", async () => {
    const key = "inbox/a/draft.json";
    const { root, batches, watcher } = await watched({ [key]:"旧","inbox/b/draft.json":"乙" });
    const file = path.join(root,key);
    const receipt = { binding:"一",type:"draft" as const,id:"a",version:"v" };
    const record = () => watcher.noteSaved(receipt,[{key,after:sha256Hex("已保存")}]);
    const next = async () => {
      await until(() => batches.length > 0);
      return batches.pop()?.receipts;
    };
    record();
    await fs.writeFile(file,"已保存");
    expect(await next()).toEqual([receipt]);
    record();
    await fs.writeFile(file,"外改");
    expect(await next()).toBeUndefined();
    record();
    await fs.writeFile(file,"已保存");
    await fs.writeFile(path.join(root,"inbox/b/draft.json"),"乙改");
    expect(await next()).toBeUndefined();
    record();
    await fs.unlink(file);
    expect(await next()).toBeUndefined();
  });
  it("K-3 忽略 . 开头的和原子写的临时文件", () => {
    expect(isIgnoredPath("/v/docs/.git")).toBe(true);
    expect(isIgnoredPath("/v/docs/a/.b.md.1a2b.sololog-tmp")).toBe(true);
    expect(isIgnoredPath("/v/docs/a/b.md")).toBe(false);
  });

  it("K-3 外部改了文章、改了首页：攒一批报上来（路径相对 docs/，首页是空串）", async () => {
    const { root, batches } = await watched({ "docs/a/b.md": "旧" });
    await fs.writeFile(path.join(root, "docs/a/b.md"), "外部改的");
    await fs.writeFile(path.join(root, "_index.md"), "新首页");
    await until(() => batches.some((batch) => batch.changed.length > 0));
    const changed = batches.flatMap((batch) => batch.changed);
    expect(changed).toContain("a/b.md");
    await until(() => batches.flatMap((batch) => batch.changed).includes(""));
  });

  it("K-3 应用自己写的（内容和记下的哈希一样）不报", async () => {
    const { root, batches, watcher } = await watched({ "docs/a/b.md": "旧" });
    const file = path.join(root, "docs/a/b.md");
    watcher.noteWrite(file, "自己写的");
    await fs.writeFile(file, "自己写的");
    await sleep(900);
    expect(batches.flatMap((batch) => batch.changed)).not.toContain("a/b.md");
  });

  it("K-3 删了文件报 removed；新建目录当作整体变了", async () => {
    const { root, batches } = await watched({ "docs/a/b.md": "x" });
    await fs.rm(path.join(root, "docs/a/b.md"));
    await until(() => batches.some((batch) => batch.removed.includes("a/b.md")));
    await fs.mkdir(path.join(root, "docs/新目录"));
    await until(() => batches.some((batch) => batch.bulk));
  });
});

it("K-3 受管变更按路径合并，元数据核实后才能匹配，工具附件不作为回执", async () => {
  const key = "tools/示例/tool.yaml";
  const index = ".solobase/locations/tools/a.json";
  const attachment = "tools/示例/config.json";
  const root = await makeVault({ [key]:"说明",[index]:"路径",[attachment]:"附件","inbox/a/draft.json":"待办" });
  const receipt = { binding:"bound",type:"tool" as const,id:"a",version:"v" };
  const changes = new ManagedChanges();
  expect(await changes.take(root)).toEqual({});
  changes.note(receipt,[{key,after:sha256Hex("说明")},{key:index,after:sha256Hex("路径")}]);
  changes.add(key);
  changes.add(index);
  expect(await changes.take(root)).toEqual({ workspace:true,scope:"catalog",receipts:[receipt] });
  changes.add(key);
  expect((await changes.take(root)).receipts).toBeUndefined();
  changes.note(receipt,[{key:attachment,after:sha256Hex("附件")}]);
  changes.add(attachment);
  expect((await changes.take(root)).receipts).toBeUndefined();
  changes.note(receipt,[{key:"bookmarks/missing.json",after:"外删"}]);
  changes.add("bookmarks/missing.json");
  expect((await changes.take(root)).receipts).toBeUndefined();
  changes.add(".solobase/format.json");
  expect((await changes.take(root)).scope).toBe("both");
  changes.add("inbox");
  changes.add("inbox/a");
  changes.add("inbox/a/draft.json");
  changes.note({...receipt,type:"draft"},[{key:"inbox/a/draft.json",after:sha256Hex("待办")}]);
  expect(await changes.take(root)).toMatchObject({ scope:"inbox",receipts:[{type:"draft"}] });
});
