import { Worker } from "node:worker_threads";
import { afterEach, describe, expect, it } from "vitest";
import type { IndexStatus } from "../../src/contract/search.ts";
import { WorkerIndex } from "../../src/index/worker.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const FILES = {
  "docs/a/b.md": "---\ntitle: 甲文章\ntags: [x]\n---\n\n## 小节\n\n讲 goroutine 的调度。\n",
  "docs/a/c.md": "---\ntitle: 乙文章\n---\n\n链到 [甲](b.md)。\n",
};

/** 建线程的函数；记下建过的线程，测试里可以把它弄死 */
function workers(dataDir: string) {
  const created: Worker[] = [];
  const create = () => {
    const worker = new Worker(new URL("../fixtures/index-worker.ts", import.meta.url), { workerData: { dataDir }, execArgv: [] });
    created.push(worker);
    return worker;
  };
  return { created, create };
}

async function until(check: () => Promise<boolean>, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error("等不到");
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe("索引在 worker 线程里跑（docs/architecture.md 6.2 节）", () => {
  it("S-1 调用转给 worker，结果、进度发回来；关掉时结束线程，之后的调用直接报错", async () => {
    const vault = await makeVault(FILES);
    const { create } = workers(await tempDir("data"));
    const statuses: IndexStatus[] = [];
    const index = new WorkerIndex(create, (status) => statuses.push(status));
    try {
      await index.open(vault);
      expect(statuses.at(-1)).toMatchObject({ ready: true, total: 2 });
      expect(await index.status()).toMatchObject({ ready: true });
      const [hit] = await index.search("goroutine");
      expect(hit).toMatchObject({ path: "a/b.md", title: "甲文章" });
      expect(hit?.sections[0]?.heading).toBe("小节");
      expect(await index.tags()).toEqual([{ tag: "x", count: 1 }]);
      expect((await index.links("a/b.md")).incoming.map((ref) => ref.path)).toEqual(["a/c.md"]);
      expect((await index.quickOpen("乙")).map((ref) => ref.path)).toEqual(["a/c.md"]);
    } finally {
      await index.close();
    }
    await expect(index.search("x")).rejects.toThrow();
  });

  it("S-1 线程意外退出了：重开一个，重新打开刚才的仓库，照样能搜", async () => {
    const vault = await makeVault(FILES);
    const { created, create } = workers(await tempDir("data"));
    const index = new WorkerIndex(create);
    try {
      await index.open(vault);
      await created[0]?.terminate();
      await until(async () => created.length === 2 && (await index.status()).ready);
      await until(async () => (await index.search("goroutine").catch(() => [])).length === 1);
    } finally {
      await index.close();
    }
  });

  it("S-1 一直起不来（重开了几次还是退出）：推一个带原因的状态，界面不会一直显示「正在建立索引」", async () => {
    const statuses: IndexStatus[] = [];
    const index = new WorkerIndex(
      () => new Worker("process.exit(3)", { eval: true }),
      (status) => statuses.push(status),
    );
    await until(async () => statuses.some((status) => status.error !== undefined));
    expect(statuses.at(-1)).toMatchObject({ ready: true, error: expect.stringContaining("索引线程退出了（3）") });
    await expect(index.search("x")).rejects.toThrow(/索引线程退出了/);
    await index.close();
  });
});
