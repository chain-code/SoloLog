import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { createCore, type Core } from "../../src/context.ts";
import type { DraftInput } from "../../src/contract/workspace.ts";
import { silentLogger } from "../../src/logger.ts";
import { cloneRepo, git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const content = {
  "_index.md": "---\ntitle: 首页\n---\n",
  "docs/甲/_index.md": "---\ntitle: 甲\n---\n",
  "docs/乙/_index.md": "---\ntitle: 乙\n---\n",
  "docs/甲/原文.md": "---\ntitle: 图像归档\n---\n\n整理图片。\n\n1. 确认格式\n2. 保存图片\n",
};

/** 每次用全新的本机目录，不能借用上一台电脑或上次会话的缓存。 */
async function client<T>(vaultPath: string, run: (core: Core) => Promise<T>) {
  const dataDir = await tempDir("offline");
  const core = await createCore({ mode: "test", vaultPath, dataDir, logger: silentLogger });
  try {
    return await run(core);
  } finally {
    await core.close();
  }
}

/** 仅为演练两个本地副本间的 Git 传递，应用的旧上传必须保持暂停。 */
function snapshot(root: string) {
  git(root, "add", ".");
  git(root, "commit", "-qm", "测试快照");
}

function note(): DraftInput {
  return {
    id: randomUUID(), title: "整理记录", type: "article", body: "还在编辑", private: true, folder: "甲",
    skill: { scenario: "", inputs: "", result: "", steps: [], example: "" },
  };
}

it("IN-01 IN-02 RES-08 换机和清空本机缓存后，待办及归档回执仍指向同一份来源", async () => {
  const { work, remote } = await makeRepoPair(content);
  const { sourceId, saved, pending } = await client(work, async ({ vault, workspace }) => {
    const { binding } = await workspace.list();
    const { sourceId } = await workspace.enable({ binding, confirmed: true });
    const path = "甲/原文.md";
    const doc = await vault.readDoc(path);
    const draft = await workspace.extract({ binding, path, version: doc.version });
    const saved = await workspace.save({ binding, draft });
    expect(saved.source).toMatchObject({ path, version: doc.version, id: expect.any(String) });
    const pending = await workspace.save({ binding, draft: note() });
    return { sourceId, saved, pending };
  });
  snapshot(work);
  git(work, "push", "-q");
  const second = await cloneRepo(remote);
  const { id, version } = saved;
  const result = await client(second, async ({ workspace }) => {
    const state = await workspace.list();
    expect(state.sourceId).toEqual(sourceId);
    const { binding } = state;
    expect(await workspace.draft({ binding, id })).toEqual(saved);
    return workspace.archive({ binding, id, version });
  });
  snapshot(second);
  git(second, "push", "-q");
  git(work, "pull", "--ff-only", "-q");
  await client(work, async ({ workspace, library }) => {
    const state = await workspace.list();
    const { binding } = state;
    expect(state.drafts.map(item => item.id)).toEqual([pending.id]);
    expect(await workspace.draft({ binding, id: pending.id })).toEqual(pending);
    expect(await workspace.archive({ binding, id, version })).toEqual(result);
    const skill = await library.detail({ binding, ref: { type: "skill", id: result.id } });
    expect(skill.draft?.source).toEqual(saved.source);
    expect(skill.draft?.skill.steps).toEqual(["确认格式", "保存图片"]);
    expect((await library.list({ binding })).filter(row => row.type === "skill").map(item => item.id)).toEqual([result.id]);
  });
  expect(git(work, "status", "--porcelain")).toBe("");
});

it("IN-02 两台电脑离线归档同一待办，合并没有文本冲突也要保留并标出两个目标", async () => {
  const { work, remote } = await makeRepoPair(content);
  const draft = note();
  const safe = { ...note(), title: "未受影响的待办" };
  const { id } = draft;
  const saved = await client(work, async ({ workspace }) => {
    const { binding } = await workspace.list();
    await workspace.enable({ binding, confirmed: true });
    await workspace.save({ binding, draft: safe });
    return workspace.save({ binding, draft });
  });
  snapshot(work);
  git(work, "push", "-q");
  const second = await cloneRepo(remote);
  await client(work, async ({ workspace }) => {
    const { binding } = await workspace.list();
    await workspace.archive({ binding, id, version: saved.version });
  });
  await client(second, async ({ workspace }) => {
    const { binding } = await workspace.list();
    const next = await workspace.save({ binding, draft: { ...draft, folder: "乙" }, version: saved.version });
    await workspace.archive({ binding, id, version: next.version });
  });
  snapshot(work);
  snapshot(second);
  git(second, "push", "-q");
  git(work, "fetch", "-q");
  // 模拟外部工具自动选择一侧重叠的管理文件，两份不同路径的文章均保留。
  git(work, "merge", "-q", "--no-edit", "-X", "ours", "origin/main");
  expect(git(work, "ls-files", "-u")).toBe("");
  await client(work, async ({ workspace, vault }) => {
    const { binding, problem, drafts } = await workspace.list();
    expect(drafts.map(item => item.id)).toEqual([safe.id]);
    expect.soft(problem ?? "").toMatch(/冲突|重复|多个|核对/);
    await expect(workspace.archive({ binding, id, version: saved.version })).rejects.toMatchObject({ code: "conflict" });
    for (const folder of ["甲", "乙"]) {
      const article = await vault.readDoc(folder + "/整理记录.md");
      await expect(vault.saveDoc(article.path, "覆盖", article.version)).rejects.toMatchObject({ code: "conflict" });
    }
  });
  for (const folder of ["甲", "乙"]) {
    expect(git(work, "show", `HEAD:docs/${folder}/整理记录.md`)).toContain(draft.body);
  }
  expect(git(work, "status", "--porcelain")).toBe("");
});
