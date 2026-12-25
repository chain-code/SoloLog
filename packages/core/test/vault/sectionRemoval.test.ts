import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { History } from "../../src/library/history/service.ts";
import type { Copy } from "../../src/library/snapshots.ts";
import { versionOf } from "../../src/util/hash.ts";
import type { VaultContext } from "../../src/vault/docs.ts";
import { articleKey, articleLocation, trackedChange } from "../../src/vault/identities.ts";
import { removeSection, sectionImpact } from "../../src/vault/sectionRemoval.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

const hidden = "---\ndraft: true\n---\n";
const cascade = "---\ncascade:\n  draft: true\n---\n";

async function setup(content: Record<string, string>, folder = "a/b") {
  const vaultRoot = await makeVault(content);
  const bin = await tempDir("trash");
  const context: VaultContext = {
    vaultRoot, watcher: null,
    platform: { trash: async file => fs.rename(file, path.join(bin, path.basename(file))) },
  };
  const read = (name: string) => fs.readFile(path.join(vaultRoot, "docs", name), "utf8");
  const preview = () => sectionImpact(context, folder);
  const remove = (version: string, action: "keep" | "delete" = "keep") =>
    removeSection(context, { binding: randomUUID(), path: folder, confirmed: true, action, version });
  return { context, vaultRoot, bin, read, preview, remove };
}

it("L-11 WS-07 保留资源只上一层，附件、子树、隐藏文件不丢，上级目录页不变", async () => {
  const { preview, remove, read, bin } = await setup({
    "docs/a/_index.md": "上级", "docs/a/b/_index.md": "目录页",
    "docs/a/b/p.md": "![原图](assets/x.png)", "docs/a/b/assets/x.png": "图片",
    "docs/a/b/sub/_index.md": "子目录", "docs/a/b/sub/n.md": "子文", "docs/a/b/.info": "隐藏",
  });
  const impact = await preview();
  expect(impact).toMatchObject({ resources: 2, folders: 2, hasContent: true, items: [] });
  expect(impact.keepProblem).toBeUndefined();
  expect(await remove(impact.version)).toEqual({ folder: "a" });
  expect(await read("a/p.md")).toBe("![原图](assets/x.png)");
  expect(await read("a/.info")).toBe("隐藏");
  expect(await read("a/assets/x.png")).toBe("图片");
  expect(await read("a/sub/n.md")).toBe("子文");
  expect(await read("a/sub/_index.md")).toBe("子目录");
  expect(await read("a/_index.md")).toBe("上级");
  expect(await fs.readdir(path.join(bin, "b"))).toEqual(["_index.md"]);
  expect(await fs.readFile(path.join(bin, "b/_index.md"), "utf8")).toBe("目录页");
  await expect(preview()).rejects.toMatchObject({ code: "not_found" });
});

it("L-11 只有目录页算空，只有附件不算空；新增文件和同名内容变更均使确认失效", async () => {
  const { preview, remove, vaultRoot } = await setup({ "docs/a/b/_index.md": "目录" });
  const empty = await preview();
  expect(empty).toMatchObject({ resources: 0, folders: 0, hasContent: false });
  const attachment = path.join(vaultRoot, "docs/a/b/x.png");
  await fs.writeFile(attachment, "000");
  await expect(remove(empty.version, "delete")).rejects.toMatchObject({ code: "conflict" });
  const next = await preview();
  expect(next).toMatchObject({ resources: 0, folders: 0, hasContent: true });
  await fs.writeFile(attachment, "111");
  await expect(remove(next.version)).rejects.toMatchObject({ code: "conflict" });
  expect(await fs.readFile(attachment, "utf8")).toBe("111");
});

it("L-11 一级目录直属文章不能升到根层，只有显式整删才全部回收", async () => {
  const { preview, remove, bin, read } = await setup({ "docs/b/p.md": "正文" }, "b");
  const impact = await preview();
  expect(impact.keepProblem).toContain("文章");
  await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
  expect(await read("b/p.md")).toBe("正文");
  expect(await remove(impact.version, "delete")).toEqual({ folder: "" });
  expect(await fs.readFile(path.join(bin, "b/p.md"), "utf8")).toBe("正文");
});

it("L-11 一级目录直属附件、空目录和私有子树可以上移，非目录页的附件不作为文章", async () => {
  const { preview, read, remove, vaultRoot } = await setup({
    "docs/b/_index.md": hidden, "docs/b/sub/_index.md": hidden,
    "docs/b/sub/p.md": "子文", "docs/b/asset.png": "图片",
  }, "b");
  await fs.mkdir(path.join(vaultRoot, "docs/b/空目录"));
  const impact = await preview();
  expect(impact.keepProblem).toBeUndefined();
  expect(impact).toMatchObject({ resources: 1, folders: 2, hasContent: true });
  await remove(impact.version);
  expect(await read("asset.png")).toBe("图片");
  expect(await read("sub/p.md")).toBe("子文");
  expect(await fs.readdir(path.join(vaultRoot, "docs/空目录"))).toEqual([]);
});

it("L-11 仅含空子目录时不能当作空目录，隐藏资料跟随但不计入数量", async () => {
  const { preview, vaultRoot, remove, read } = await setup({ "docs/a/b/.hidden/p.md": "隐藏" });
  await fs.mkdir(path.join(vaultRoot, "docs/a/b/sub"));
  const impact = await preview();
  expect(impact).toMatchObject({ resources: 0, folders: 1, hasContent: true });
  await remove(impact.version);
  expect(await read("a/.hidden/p.md")).toBe("隐藏");
});

it.each(["---\ndraft: true\n", "---\ndraft: [\n---\n", "---\ndraft: 未知\n---\n"])(
  "PUB-01 原目录私有标记不能确认时保留受限，仍可主动整组回收 %s",
  async page => {
    const { preview, remove, bin } = await setup({ "docs/a/b/_index.md": page, "docs/a/b/p.md": "内容" });
    const impact = await preview();
    expect(impact.keepProblem).toContain("私有");
    await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
    await remove(impact.version, "delete");
    expect(await fs.readFile(path.join(bin, "b/p.md"), "utf8")).toBe("内容");
  },
);

it("L-11 上级同名不能合并，确认后才出现的冲突一样不覆盖", async () => {
  const { preview, remove, read, vaultRoot } = await setup({
    "docs/a/b/z/p.md": "正文", "docs/a/b/file.md": "另一篇",
  });
  const impact = await preview();
  await fs.mkdir(path.join(vaultRoot, "docs/a/z"));
  expect((await preview()).keepProblem).toContain("同名");
  await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
  expect(await read("a/b/file.md")).toBe("另一篇");
  expect(await read("a/b/z/p.md")).toBe("正文");
});

it.each([hidden, cascade])("PUB-01 删除私有祖先不能扩大公开范围 %s", async marker => {
  const { preview, remove, read } = await setup({
    "docs/a/b/_index.md": marker, "docs/a/b/sub/p.md": "未公开",
  });
  const impact = await preview();
  expect(impact.keepProblem).toContain("私有");
  await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
  expect(await read("a/b/sub/p.md")).toBe("未公开");
});

it("PUB-01 上级或子文的标记损坏都不能用来证明内容仍私有", async () => {
  const { preview, remove } = await setup({
    "docs/a/_index.md": "---\ndraft: [\n---\n", "docs/a/b/_index.md": hidden,
    "docs/a/b/old.md": hidden, "docs/a/b/note.md": "---\n", "docs/a/b/img.png": "图片",
  });
  const impact = await preview();
  expect(impact.keepProblem).toContain("note.md");
  await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
});

it("PUB-01 保留时重新计算上级权限，先前受限也不能突然公开", async () => {
  const { vaultRoot, preview, remove } = await setup({
    "docs/a/_index.md": hidden, "docs/a/b/_index.md": hidden, "docs/a/b/p.md": "正文",
  });
  const impact = await preview();
  expect(impact.keepProblem).toBeUndefined();
  await fs.writeFile(path.join(vaultRoot, "docs/a/_index.md"), "公开");
  await expect(remove(impact.version)).rejects.toThrow(/私有/);
});

it.each([["上级", hidden, "子文"], [cascade, "公开", "正文"], ["---\ndraft: false\n---\n", hidden, "子文"]])(
  "PUB-01 本身私有或上级仍限制时可保留，私有子树不误拦",
  async (parent, own, text) => {
    const { preview, remove, read } = await setup({
      "docs/a/_index.md": parent, "docs/a/b/_index.md": hidden, "docs/a/b/p.md": own,
      "docs/a/b/sub/_index.md": hidden, "docs/a/b/sub/x.md": text,
    });
    const impact = await preview();
    expect(impact.keepProblem).toBeUndefined();
    await remove(impact.version);
    expect(await read("a/p.md")).toBe(own);
    expect(await read("a/sub/x.md")).toBe(text);
  },
);

it("L-11 回收失败时已上移的子树和附件退回原位", async () => {
  const { context, read, preview, remove } = await setup({
    "docs/a/b/f.md": "正文", "docs/a/b/x/p.png": "图片", "docs/a/b/_index.md": "目录",
  });
  context.platform.trash = async () => { throw new Error("回收失败"); };
  await expect(remove((await preview()).version)).rejects.toThrow("回收失败");
  expect(await read("a/b/f.md")).toBe("正文");
  expect(await read("a/b/x/p.png")).toBe("图片");
  expect(await read("a/b/_index.md")).toBe("目录");
  await expect(read("a/f.md")).rejects.toMatchObject({ code: "ENOENT" });
});

it("L-11 回退时原址被占用也不会覆盖新文件，继续恢复其他项目并指出保留的位置", async () => {
  const { context, read, preview, remove } = await setup({ "docs/a/b/x.md": "原文", "docs/a/b/y.md": "另一篇" });
  context.platform.trash = async dir => {
    await fs.writeFile(path.join(dir, "y.md"), "他人新建");
    throw new Error("回收失败");
  };
  await expect(remove((await preview()).version)).rejects.toThrow(/上级.*y\.md/);
  expect(await read("a/b/x.md")).toBe("原文");
  expect(await read("a/b/y.md")).toBe("他人新建");
  expect(await read("a/y.md")).toBe("另一篇");
});

it("L-11 保留操作途中新增内容必须中断且回退，不回收未确认的文件", async () => {
  const { vaultRoot, read, preview, remove } = await setup({ "docs/a/b/x.md": "正文" });
  const impact = await preview();
  const rename = fs.rename;
  const hook = vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    await rename(from, to);
    await fs.writeFile(path.join(vaultRoot, "docs/a/b/new.md"), "新增");
  });
  try {
    await expect(remove(impact.version)).rejects.toMatchObject({ code: "conflict" });
  } finally {
    hook.mockRestore();
  }
  expect(await read("a/b/x.md")).toBe("正文");
  expect(await read("a/b/new.md")).toBe("新增");
});

it("L-11 目标在迁移中途出现同名文件，已经移动的内容原路退回", async () => {
  const { read, preview, remove } = await setup({ "docs/a/b/x.md": "正文", "docs/a/b/y.md": "另一篇" });
  const impact = await preview();
  const rename = fs.rename;
  let taken = "";
  const hook = vi.spyOn(fs, "rename").mockImplementationOnce(async (from, to) => {
    await rename(from, to);
    taken = path.basename(String(to)) === "x.md" ? "y.md" : "x.md";
    await fs.writeFile(path.join(path.dirname(String(to)), taken), "他人新建");
  });
  try {
    await expect(remove(impact.version)).rejects.toMatchObject({
      code: "conflict", message: expect.stringMatching(/^目标已存在：[xy]\.md$/),
    });
  } finally {
    hook.mockRestore();
  }
  expect(await read("a/b/x.md")).toBe("正文");
  expect(await read("a/b/y.md")).toBe("另一篇");
  expect(await read("a/" + taken)).toBe("他人新建");
});

it("L-11 上级目录页不能借链接读取其他位置", async () => {
  const { preview, vaultRoot } = await setup({ "docs/a/b/_index.md": hidden, "docs/a/b/x.md": "正文" });
  await fs.symlink(await tempDir("outside"), path.join(vaultRoot, "docs/a/_index.md"), "junction");
  await expect(preview()).rejects.toMatchObject({ code: "bad_request" });
});

it("L-11 禁止操作根目录、越界路径与跳转链接", async () => {
  const { context, vaultRoot, preview } = await setup({ "docs/a/b/p.md": "正文" });
  await expect(sectionImpact(context, "")).rejects.toMatchObject({ code: "bad_request" });
  await expect(sectionImpact(context, "../外部")).rejects.toMatchObject({ code: "bad_request" });
  await fs.symlink(path.join(vaultRoot, "docs/a/b"), path.join(vaultRoot, "docs/alias"), "junction");
  await expect(sectionImpact(context, "alias")).rejects.toMatchObject({ code: "bad_request" });
  await fs.symlink(await tempDir("outside"), path.join(vaultRoot, "docs/a/b/link"), "junction");
  await expect(preview()).rejects.toMatchObject({ code: "bad_request" });
});

function original(location: string): Copy {
  return {
    data: new Map([["docs/" + location, Buffer.from("初始")]]),
    item: { type: "article", id: "path:" + location, title: location, path: location, folder: "", private: false,
      description: "", inherited: false, dependencies: [], files: [], missing: [], fileNames: [], version: "旧" },
  };
}

it("L-11 HIST-01 普通目录移位保留目录页身份，整删清除本库历史", async () => {
  const { vaultRoot } = await setup({ "docs/a/b/_index.md": "目录" });
  const files = new WorkspaceFiles(vaultRoot, () => {});
  const history = new History();
  const page = original("a/b/_index.md");
  history.remember(vaultRoot, page);
  history.relocate(vaultRoot, "a/b", "c");
  expect(page.item.path).toBe("c/_index.md");
  history.relocate(vaultRoot, "c");
  history.relocate(vaultRoot, "c", "d");
  expect(page.item.path).toBe("c/_index.md");
  const id = randomUUID();
  await files.create(articleKey(id), JSON.stringify({ path: "a/b/_index.md", version: versionOf("目录") }));
  await trackedChange(files, "a/b", async () => {}, () => undefined);
  expect(await articleLocation(files, id)).toBe("");
});

it.each([["b", ""], ["a/b", "a/"]])("L-11 HIST-01 上移 %s 保留身份和历史，目录页不挂到上级", async (folder, prefix) => {
  const source = folder + "/sub/p.md";
  const index = folder + "/_index.md";
  const { read, preview, remove, vaultRoot } = await setup({
    ["docs/" + source]: "正文", ["docs/" + index]: "目录", ["docs/" + prefix + "_index.md"]: "上级",
  }, folder);
  const files = new WorkspaceFiles(vaultRoot, () => {});
  const id = randomUUID();
  const page = randomUUID();
  await files.create(articleKey(id), JSON.stringify({ path: source, version: versionOf("正文") }));
  await files.create(articleKey(page), JSON.stringify({ path: index, version: versionOf("目录") }));
  const history = new History();
  const child = original(source);
  const removed = original(index);
  history.remember(vaultRoot, child);
  history.remember(vaultRoot, removed);
  const impact = await preview();
  const moved = await trackedChange(files, folder, () => remove(impact.version), r => r.folder,
    { journal: path.join(vaultRoot, "txn"), sourceId: randomUUID() });
  history.relocate(vaultRoot, folder, moved.folder);
  const target = prefix + "sub/p.md";
  expect(await read(target)).toBe("正文");
  expect(await articleLocation(files, id)).toBe(target);
  expect(await articleLocation(files, page)).toBe("");
  expect(child.item.path).toBe(target);
  expect(child.item.id).toBe("path:" + target);
  expect(child.data.get("docs/" + target)?.toString()).toBe("初始");
  expect(removed.item.path).toBe(index);
});
