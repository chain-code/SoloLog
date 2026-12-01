import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSettings } from "../../src/contract/settings.ts";
import { localImageRefs } from "../../src/vault/docAssets.ts";
import {
  createDoc,
  moveDoc,
  readDoc,
  renameDoc,
  resolveSectionDir,
  saveDoc,
  setDocProps,
  trashDoc,
  type VaultContext,
} from "../../src/vault/docs.ts";
import { renameSection, setSectionProps, trashSection } from "../../src/vault/sections.ts";
import type { VaultWatcher } from "../../src/vault/watcher.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

async function setup(files: Record<string, string | Uint8Array> = {}) {
  const vaultRoot = await makeVault(files);
  const watcher = { noteWrite: vi.fn(), noteRemoval: vi.fn(), forget: vi.fn() };
  const context: VaultContext = {
    vaultRoot,
    settings: defaultSettings(),
    watcher: watcher as unknown as VaultWatcher,
    platform: {
      async trash(file) {
        await fs.rm(file, { recursive: true, force: true });
      },
    },
  };
  const docs = (relative: string) => path.join(vaultRoot, "docs", ...relative.split("/"));
  const read = (relative: string) => fs.readFile(docs(relative), "utf8");
  return { vaultRoot, context, watcher, docs, read };
}

/** Windows 上不用管理员权限也能建的目录链接（junction）；建不了的环境跳过 */
async function linkDir(target: string, link: string): Promise<boolean> {
  try {
    await fs.symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    return false;
  }
}

describe("front matter 改属性：不会写坏文件（E-7、E-8）", () => {
  it("E-8 空的 front matter（--- 紧挨着 ---）打开私有：读回来是私有，正文不变；再保存 draft 还在", async () => {
    const { context, read } = await setup({ "docs/a/b.md": "---\n---\n正文\n" });
    const before = await readDoc(context.vaultRoot, "a/b.md");
    const { version } = await setDocProps(context, "a/b.md", { private: true }, before.version);
    expect(await read("a/b.md")).toBe("---\ndraft: true\n---\n正文\n");
    const after = await readDoc(context.vaultRoot, "a/b.md");
    expect(after.props.private).toBe(true);
    expect(after.version).toBe(version);
    await saveDoc(context, "a/b.md", "改了正文\n", version);
    expect(await read("a/b.md")).toBe("---\ndraft: true\n---\n改了正文\n");
  });

  it("E-7 多行的文字（标题）：写成一行带转义的双引号字符串，文件还能解析，读回来就是填的", async () => {
    const { context } = await setup({ "docs/a/b.md": '---\r\ntitle: "甲"\r\nweight: 1\r\n---\r\n正文\r\n' });
    const before = await readDoc(context.vaultRoot, "a/b.md");
    await setDocProps(context, "a/b.md", { title: "第一行\n第二行" }, before.version);
    const after = await readDoc(context.vaultRoot, "a/b.md");
    expect(after.frontMatterError).toBeUndefined();
    expect(after.props.title).toBe("第一行\n第二行");
    const raw = await fs.readFile(path.join(context.vaultRoot, "docs", "a", "b.md"), "utf8");
    expect(raw.replace(/\r\n/g, "")).not.toMatch(/\n/);
  });
});

describe("重命名、移动、删除不会弄丢文件", () => {
  it("L-8 改成同目录已有的名字报 conflict，那篇文章原样留着", async () => {
    const { context, read } = await setup({ "docs/a/one.md": "一\n", "docs/a/two.md": "二\n" });
    await expect(renameDoc(context, "a/one.md", "two")).rejects.toMatchObject({ code: "conflict" });
    expect(await read("a/two.md")).toBe("二\n");
    expect(await read("a/one.md")).toBe("一\n");
  });

  it("L-7、L-8 _index 是目录页的名字，文章不能用", async () => {
    const { context } = await setup({ "docs/a/one.md": "一\n" });
    await expect(createDoc(context, "a", "_index")).rejects.toMatchObject({ code: "bad_request" });
    await expect(renameDoc(context, "a/one.md", "_INDEX")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("L-9 只有这篇用的图片搬过去；别的文章也在用的复制一份过去，原来的留着", async () => {
    const { context, docs, read } = await setup({
      "docs/a/note.md": "---\ntitle: 笔记\n---\n\n![图](assets/note-1.png)\n![共用](assets/shared.png)\n<img src=\"assets/%E4%B8%AD.png\">\n",
      "docs/a/other.md": "![共用](assets/shared.png)\n",
      "docs/a/assets/note-1.png": PNG,
      "docs/a/assets/shared.png": PNG,
      "docs/a/assets/中.png": PNG,
      "docs/b/_index.md": "---\ntitle: 乙\n---\n",
    });
    const { path: moved } = await moveDoc(context, "a/note.md", "b");
    expect(moved).toBe("b/note.md");
    expect(await read("b/note.md")).toContain("assets/note-1.png");
    await expect(fs.stat(docs("b/assets/note-1.png"))).resolves.toBeTruthy();
    await expect(fs.stat(docs("b/assets/中.png"))).resolves.toBeTruthy();
    await expect(fs.stat(docs("a/assets/note-1.png"))).rejects.toThrow();
    // 共用的复制一份过去，两边都能显示
    await expect(fs.stat(docs("a/assets/shared.png"))).resolves.toBeTruthy();
    await expect(fs.stat(docs("b/assets/shared.png"))).resolves.toBeTruthy();
  });

  it("L-9 共用看整个仓库：子目录里的文章用 ../ 引用的图片也算共用，复制不搬", async () => {
    const { context, docs } = await setup({
      "docs/a/note.md": "![图](assets/shot.png)\n",
      "docs/a/sub/deep.md": "![同一张](../assets/shot.png)\n",
      "docs/a/assets/shot.png": PNG,
      "docs/b/_index.md": "---\ntitle: 乙\n---\n",
    });
    await moveDoc(context, "a/note.md", "b");
    await expect(fs.stat(docs("a/assets/shot.png"))).resolves.toBeTruthy();
    await expect(fs.stat(docs("b/assets/shot.png"))).resolves.toBeTruthy();
  });

  it("L-9 目标处已有同名图片：内容一样就不搬；不一样报 conflict，文章和图片都不动", async () => {
    const other = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01]);
    const { context, docs } = await setup({
      "docs/a/same.md": "![图](assets/same.png)\n",
      "docs/a/diff.md": "![图](assets/image.png)\n",
      "docs/a/assets/same.png": PNG,
      "docs/a/assets/image.png": PNG,
      "docs/b/_index.md": "---\ntitle: 乙\n---\n",
      "docs/b/assets/same.png": PNG,
      "docs/b/assets/image.png": other,
    });
    await expect(moveDoc(context, "a/diff.md", "b")).rejects.toMatchObject({ code: "conflict", message: expect.stringContaining("assets/image.png") });
    await expect(fs.stat(docs("a/diff.md"))).resolves.toBeTruthy();
    await expect(fs.stat(docs("b/diff.md"))).rejects.toThrow();
    expect(new Uint8Array(await fs.readFile(docs("b/assets/image.png")))).toEqual(other);
    expect((await moveDoc(context, "a/same.md", "b")).path).toBe("b/same.md");
    expect(new Uint8Array(await fs.readFile(docs("b/assets/same.png")))).toEqual(PNG);
  });

  it("L-9 只认相对文章目录、在目录里面的图片地址", () => {
    const body = [
      "![a](assets/a.png)",
      "![b](<assets/有 空格.png> \"标题\")",
      "![c](https://example.com/c.png)",
      "![d](../up.png)",
      "![e](/abs.png)",
      "![f](data:image/png;base64,xx)",
      "![g](doc.md)",
      "![h](./assets/h.png?x=1#y)",
    ].join("\n");
    expect(localImageRefs(body)).toEqual(["assets/a.png", "assets/有 空格.png", "assets/h.png"]);
  });

  it("L-10 回收站失败时收回给监听的记号（以后真正的删除不会被当成自己的）", async () => {
    const { context, watcher } = await setup({ "docs/a/one.md": "一\n" });
    context.platform = {
      async trash() {
        throw new Error("文件被占用");
      },
    };
    await expect(trashDoc(context, "a/one.md")).rejects.toThrow("文件被占用");
    expect(watcher.noteRemoval).toHaveBeenCalled();
    expect(watcher.forget).toHaveBeenCalledWith(watcher.noteRemoval.mock.calls[0]?.[0]);
  });
});

describe("K-3 文章在外面被删了以后保存", () => {
  it("K-3 按最近一次读到的 front matter 重新创建：私有、标题、标签不丢，换行符照旧", async () => {
    const { context, read, docs } = await setup({
      "docs/a/secret.md": "---\r\ntitle: 秘密计划\r\ndraft: true\r\ntags: [x]\r\n---\r\n原来的正文\r\n",
    });
    const opened = await readDoc(context.vaultRoot, "a/secret.md");
    await fs.rm(docs("a/secret.md"));
    const saved = await saveDoc(context, "a/secret.md", "改过的正文\n", opened.version);
    expect(saved.recreated).toBe(true);
    expect(await read("a/secret.md")).toBe("---\r\ntitle: 秘密计划\r\ndraft: true\r\ntags: [x]\r\n---\r\n改过的正文\r\n");
    expect((await readDoc(context.vaultRoot, "a/secret.md")).props.private).toBe(true);
  });
});

describe("L-8～L-11 在应用里移走、删掉的文章，晚到的保存不重新创建它", () => {
  it("L-9 移动：原来的位置不会多出一份（私有的会变成公开的）；新位置照常保存", async () => {
    const { context, docs } = await setup({ "docs/a/secret.md": "---\ntitle: 秘密\ndraft: true\n---\n正文\n", "docs/b/_index.md": "---\ntitle: B\n---\n" });
    const opened = await readDoc(context.vaultRoot, "a/secret.md");
    const moved = await moveDoc(context, "a/secret.md", "b");
    await expect(saveDoc(context, "a/secret.md", "晚到的\n", opened.version)).rejects.toMatchObject({ code: "not_found" });
    expect(existsSync(docs("a/secret.md"))).toBe(false);
    const there = await readDoc(context.vaultRoot, moved.path);
    await saveDoc(context, moved.path, "新正文\n", there.version);
    // 移回来以后，原来的位置又能存了；再被外面删掉还是按最近读到的重新创建
    await moveDoc(context, moved.path, "a");
    const back = await readDoc(context.vaultRoot, "a/secret.md");
    await fs.rm(docs("a/secret.md"));
    expect((await saveDoc(context, "a/secret.md", "还在\n", back.version)).recreated).toBe(true);
    expect((await readDoc(context.vaultRoot, "a/secret.md")).props.private).toBe(true);
  });

  it("L-10、L-11 删除文章、目录改名：里面的文章晚到的保存也不重新创建", async () => {
    const { context, docs } = await setup({ "docs/a/one.md": "---\ntitle: 一\n---\n正文\n", "docs/b/two.md": "---\ntitle: 二\n---\n正文\n" });
    const one = await readDoc(context.vaultRoot, "a/one.md");
    await trashDoc(context, "a/one.md");
    await expect(saveDoc(context, "a/one.md", "晚到的\n", one.version)).rejects.toMatchObject({ code: "not_found" });
    expect(existsSync(docs("a/one.md"))).toBe(false);
    const two = await readDoc(context.vaultRoot, "b/two.md");
    await renameSection(context, "b", "c");
    await expect(saveDoc(context, "b/two.md", "晚到的\n", two.version)).rejects.toThrow();
    expect(existsSync(docs("b/two.md"))).toBe(false);
  });
});

describe("同一篇文章的保存和改属性不会互相覆盖", () => {
  it("E-3、E-7 同时用同一个版本号保存和改属性：一个成功，另一个报 conflict，没有悄悄丢掉的", async () => {
    for (let round = 0; round < 10; round += 1) {
      const { context, read } = await setup({ "docs/a/b.md": "---\ntitle: 甲\n---\n正文\n" });
      const { version } = await readDoc(context.vaultRoot, "a/b.md");
      const results = await Promise.allSettled([
        setDocProps(context, "a/b.md", { private: true }, version),
        saveDoc(context, "a/b.md", "新正文\n", version),
      ]);
      const ok = results.filter((result) => result.status === "fulfilled");
      const failed = results.filter((result) => result.status === "rejected");
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({ code: "conflict" });
      const content = await read("a/b.md");
      expect(content === "---\ntitle: 甲\ndraft: true\n---\n正文\n" || content === "---\ntitle: 甲\n---\n新正文\n").toBe(true);
      await cleanupTempDirs();
    }
  });
});

describe("通用规则 4：链接不能把写入带到外面", () => {
  it("L-9 搬图片时两头的真实位置都要在 docs/ 里：源或目标的图片目录是指到外面的链接时不搬", async () => {
    const outsideFrom = await tempDir("outside-from");
    const outsideTo = await tempDir("outside-to");
    await fs.writeFile(path.join(outsideFrom, "pic.png"), PNG);
    const { context, docs } = await setup({
      "docs/a/from.md": "![图](assets/pic.png)\n",
      "docs/c/to.md": "![图](img/own.png)\n",
      "docs/c/img/own.png": PNG,
      "docs/b/_index.md": "---\ntitle: 乙\n---\n",
    });
    if (!(await linkDir(outsideFrom, docs("a/assets")))) return;
    if (!(await linkDir(outsideTo, docs("b/img")))) return;
    await moveDoc(context, "a/from.md", "b");
    expect(await fs.readdir(outsideFrom)).toEqual(["pic.png"]);
    await moveDoc(context, "c/to.md", "b");
    expect(await fs.readdir(outsideTo)).toEqual([]);
    await expect(fs.stat(docs("c/img/own.png"))).resolves.toBeTruthy();
  });

  it("L-11 指回 docs 本身的目录链接不能当成子目录去删", async () => {
    const { context, docs } = await setup({ "docs/a/b.md": "x" });
    if (!(await linkDir(docs(""), docs("a/loop")))) return;
    await expect(resolveSectionDir(context.vaultRoot, "a/loop")).rejects.toMatchObject({ code: "bad_request" });
    await expect(trashSection(context, "a/loop")).rejects.toMatchObject({ code: "bad_request" });
    await expect(fs.stat(docs("a/b.md"))).resolves.toBeTruthy();
  });

  it("L-12 目录页是指到外面的文件链接时不写（建不了文件链接的环境跳过）", async () => {
    const outside = await tempDir("outside");
    const target = path.join(outside, "victim.md");
    await fs.writeFile(target, "---\ntitle: 外面\n---\n");
    const { context, docs } = await setup({ "docs/a/b.md": "x" });
    try {
      await fs.symlink(target, docs("a/_index.md"), "file");
    } catch {
      return;
    }
    await expect(setSectionProps(context, "a", { weight: 3 })).rejects.toMatchObject({ code: "bad_request" });
    expect(await fs.readFile(target, "utf8")).toBe("---\ntitle: 外面\n---\n");
  });
});

describe("别的情况", () => {
  it("不是 UTF-8 的文件不改，免得写坏", async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("---\ntitle: x\n---\n", "utf16le")]);
    const { context, docs } = await setup({ "docs/a/b.md": utf16 });
    const { version } = await readDoc(context.vaultRoot, "a/b.md");
    await expect(saveDoc(context, "a/b.md", "x", version)).rejects.toMatchObject({ code: "bad_request" });
    await expect(setDocProps(context, "a/b.md", { weight: 1 }, version)).rejects.toMatchObject({ code: "bad_request" });
    expect(Buffer.compare(await fs.readFile(docs("a/b.md")), utf16)).toBe(0);
  });

  it("L-12 打开着的目录页改属性时核对版本号", async () => {
    const { context } = await setup({ "docs/a/_index.md": "---\ntitle: 甲\n---\n" });
    await expect(setSectionProps(context, "a", { weight: 2 }, "旧的版本号")).rejects.toMatchObject({ code: "conflict" });
    const { version } = await readDoc(context.vaultRoot, "a/_index.md");
    await expect(setSectionProps(context, "a", { weight: 2 }, version)).resolves.toMatchObject({ version: expect.any(String) });
  });

  it("首页是指到外面的链接时不读也不写（建不了文件链接的环境跳过）", async () => {
    const outside = await tempDir("outside");
    const target = path.join(outside, "home.md");
    await fs.writeFile(target, "外面的首页\n");
    const vaultRoot = await tempDir("vault");
    await writeFiles(vaultRoot, { "docs/a.md": "x" });
    try {
      await fs.symlink(target, path.join(vaultRoot, "_index.md"), "file");
    } catch {
      return;
    }
    await expect(readDoc(vaultRoot, "")).rejects.toMatchObject({ code: "bad_request" });
  });
});
