import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { articleFileName, cleanName } from "../../src/contract/names.ts";
import { defaultSettings, type Settings } from "../../src/contract/settings.ts";
import { lastUrl, insertImage } from "../../src/vault/assets.ts";
import {
  createDoc,
  moveDoc,
  readDoc,
  renameDoc,
  saveDoc,
  setDocProps,
  trashDoc,
  updateDoc,
  type VaultContext,
} from "../../src/vault/docs.ts";
import { createSection, moveSection, renameSection, sectionStats, setSectionProps, trashSection } from "../../src/vault/sections.ts";
import { renderTemplate } from "../../src/vault/template.ts";
import { cleanupTempDirs, makeVault, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

async function setup(files: Record<string, string> = {}, settings: Partial<Settings> = {}) {
  const vaultRoot = await makeVault(files);
  const trashed: string[] = [];
  const trashDir = await tempDir("trash");
  const context: VaultContext = {
    vaultRoot,
    settings: { ...defaultSettings(), ...settings },
    watcher: null,
    platform: {
      async trash(file) {
        trashed.push(file);
        await fs.rename(file, path.join(trashDir, path.basename(file)));
      },
    },
  };
  const read = (relative: string) => fs.readFile(path.join(vaultRoot, "docs", ...relative.split("/")), "utf8");
  return { vaultRoot, context, trashed, read };
}

describe("通用规则 5 文件名整理", () => {
  it("L-7 去掉首尾空白和 .md，非法字符换成 -，空白换成 -，连续的 - 合成一个，去掉开头的 . 和末尾的 . 空格", () => {
    expect(cleanName("  Go 语言 基础.md ")).toBe("Go-语言-基础");
    expect(cleanName('a/b\\c:d*e?f"g<h>i|j')).toBe("a-b-c-d-e-f-g-h-i-j");
    expect(cleanName("..隐藏..")).toBe("隐藏");
    expect(cleanName("a  --  b")).toBe("a-b");
    expect(articleFileName("新文章")).toBe("新文章.md");
    expect(cleanName("   ")).toBe("");
    expect(articleFileName("...")).toBe("");
  });
});

describe("C-2 文章模板", () => {
  it("C-2 替换标题和日期，标题里的 \\ 和 \" 转义", () => {
    const text = renderTemplate('---\ntitle: "{{title}}"\ndate: {{date}}\n---', 'a"b\\c', new Date(2026, 10, 23, 9, 5, 7));
    expect(text).toBe('---\ntitle: "a\\"b\\\\c"\ndate: 2026-11-23 09:05:07\n---\n');
  });

  it("C-2 模板里的 {{title}} 不在引号里时，不安全的标题加双引号；在单引号里时单引号写两个（M5 复核）", () => {
    expect(renderTemplate("title: {{title}}", "新-文章")).toBe("title: 新-文章\n");
    expect(renderTemplate("title: {{title}}", "Go: 并发")).toBe('title: "Go: 并发"\n');
    expect(renderTemplate("title: {{title}}", "[笔记] 一")).toBe('title: "[笔记] 一"\n');
    expect(renderTemplate("title: {{title}}", "C# 入门")).toBe('title: "C# 入门"\n');
    expect(renderTemplate("title: '{{title}}'", "It's")).toBe("title: 'It''s'\n");
  });
});

describe("E-3 保存", () => {
  it("E-3 保留原来的 front matter 和 \\r\\n 换行，返回新版本号", async () => {
    const { context, read } = await setup({ "docs/a/b.md": "---\r\ntitle: B # 注释\r\n---\r\n旧正文\r\n" });
    const doc = await readDoc(context.vaultRoot, "a/b.md");
    expect(doc.body).toBe("旧正文\n");
    const saved = await saveDoc(context, "a/b.md", "新正文\n第二行\n", doc.version);
    expect(await read("a/b.md")).toBe("---\r\ntitle: B # 注释\r\n---\r\n新正文\r\n第二行\r\n");
    expect(saved.version).not.toBe(doc.version);
    expect((await readDoc(context.vaultRoot, "a/b.md")).version).toBe(saved.version);
  });

  it("E-6 版本号对不上时不写，报 conflict 并带上现在的版本号", async () => {
    const { context, read } = await setup({ "docs/a/b.md": "---\ntitle: B\n---\n正文\n" });
    const doc = await readDoc(context.vaultRoot, "a/b.md");
    await fs.writeFile(path.join(context.vaultRoot, "docs/a/b.md"), "---\ntitle: B\n---\n外部改的\n");
    const current = await readDoc(context.vaultRoot, "a/b.md");
    await expect(saveDoc(context, "a/b.md", "我的\n", doc.version)).rejects.toMatchObject({
      code: "conflict",
      details: { version: current.version },
    });
    expect(await read("a/b.md")).toContain("外部改的");
    // 「用我的版本覆盖」：带上现在的版本号重新保存，front matter 用文件里现在的
    await saveDoc(context, "a/b.md", "我的\n", current.version);
    expect(await read("a/b.md")).toBe("---\ntitle: B\n---\n我的\n");
  });

  it("E-3 没有 front matter 的文件，按模板补上，和正文之间空一行", async () => {
    const { context, read } = await setup({ "docs/a/无头.md": "正文\n" });
    const doc = await readDoc(context.vaultRoot, "a/无头.md");
    await saveDoc(context, "a/无头.md", "改过的正文\n", doc.version);
    const text = await read("a/无头.md");
    expect(text.startsWith('---\ntitle: "无头"\nweight: 1\n')).toBe(true);
    expect(text.endsWith("---\n\n改过的正文\n")).toBe(true);
  });

  it("K-3 文章被外部删了，保存会重新创建它", async () => {
    const { context, read } = await setup({ "docs/a/b.md": "---\ntitle: B\n---\n正文\n" });
    const doc = await readDoc(context.vaultRoot, "a/b.md");
    await fs.rm(path.join(context.vaultRoot, "docs/a/b.md"));
    await saveDoc(context, "a/b.md", "还在\n", doc.version);
    expect(await read("a/b.md")).toContain("还在");
  });

  it("E-12 首页也能保存", async () => {
    const { context, vaultRoot } = await setup();
    const home = await readDoc(vaultRoot, "");
    await saveDoc(context, "", "新首页\n", home.version);
    expect(await fs.readFile(path.join(vaultRoot, "_index.md"), "utf8")).toBe("---\ntitle: Home\n---\n新首页\n");
  });
});

describe("E-7～E-9 文章属性", () => {
  it("E-7 只改 front matter 里的那个字段，正文不动；E-8 私有写 draft: true，关掉删去", async () => {
    const { context, read } = await setup({ "docs/a/b.md": '---\ntitle: "B"\n# bookToc: true\n---\n正文\n' });
    let doc = await readDoc(context.vaultRoot, "a/b.md");
    let { version } = await setDocProps(context, "a/b.md", { title: "新的", private: true, tags: ["Go"] }, doc.version);
    expect(await read("a/b.md")).toBe('---\ntitle: "新的"\n# bookToc: true\ndraft: true\ntags:\n  - Go\n---\n正文\n');
    ({ version } = await setDocProps(context, "a/b.md", { private: false, tags: [] }, version));
    expect(await read("a/b.md")).toBe('---\ntitle: "新的"\n# bookToc: true\n---\n正文\n');
    doc = await readDoc(context.vaultRoot, "a/b.md");
    expect(doc.version).toBe(version);
    await expect(setDocProps(context, "a/b.md", { weight: 2 }, "旧版本")).rejects.toMatchObject({ code: "conflict" });
  });

  it("E-12 首页没有属性", async () => {
    const { context, vaultRoot } = await setup();
    const home = await readDoc(vaultRoot, "");
    await expect(setDocProps(context, "", { title: "x" }, home.version)).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("M5 核查：目录页的大小写、一次写完、标签去重", () => {
  const supportsCase = process.platform === "win32" || process.platform === "darwin";

  it.runIf(supportsCase)("H1 路径写成 _INDEX.md、_Index.MD 打开的仍是目录页（文件系统不分大小写）；路径换成真实的写法", async () => {
    const { vaultRoot } = await setup({ "docs/收集箱/_index.md": "---\ntitle: 收集箱\ndraft: true\n---\n", "docs/Go/a.md": "---\ntitle: A\n---\n" });
    for (const variant of ["收集箱/_INDEX.md", "收集箱/_Index.MD"]) {
      const doc = await readDoc(vaultRoot, variant);
      expect(doc).toMatchObject({ kind: "section", path: "收集箱/_index.md" });
    }
    expect((await readDoc(vaultRoot, "go/A.MD")).path).toBe("Go/a.md");
  });

  it("M1 正文和属性一次写入；改属性做不了（一行的 {…}）时正文也不动；版本号对不上时拒绝", async () => {
    const { context, vaultRoot, read } = await setup({
      "docs/a/ok.md": "---\ntitle: 原来\n---\n\n原来的正文\n",
      "docs/a/inline.md": "---\n{title: 一行}\n---\n\n原来的正文\n",
    });
    const ok = await readDoc(vaultRoot, "a/ok.md");
    const saved = await updateDoc(context, "a/ok.md", { body: "新的正文\n", patch: { title: "新标题", tags: ["x"] } }, ok.version);
    const after = await readDoc(vaultRoot, "a/ok.md");
    expect(after).toMatchObject({ title: "新标题", body: "新的正文\n", version: saved.version });
    expect(after.props.tags).toEqual(["x"]);
    await expect(updateDoc(context, "a/ok.md", { body: "再改" }, ok.version)).rejects.toMatchObject({ code: "conflict", details: { version: saved.version } });
    const inline = await readDoc(vaultRoot, "a/inline.md");
    const before = await read("a/inline.md");
    await expect(updateDoc(context, "a/inline.md", { body: "不该写进去\n", patch: { title: "x" } }, inline.version)).rejects.toThrow();
    expect(await read("a/inline.md")).toBe(before);
    // 只改正文时一行的 front matter 原样留着
    await updateDoc(context, "a/inline.md", { body: "只改正文\n" }, inline.version);
    expect(await read("a/inline.md")).toBe("---\n{title: 一行}\n---\n只改正文\n");
  });

  it("L9 重复的标签只写一次", async () => {
    const { context, vaultRoot, read } = await setup({ "docs/a/b.md": "---\ntitle: B\n---\n" });
    await setDocProps(context, "a/b.md", { tags: ["Go", "Go", "并发"] }, (await readDoc(vaultRoot, "a/b.md")).version);
    expect((await read("a/b.md")).match(/Go/g)).toHaveLength(1);
  });
});

describe("L-7～L-10 文章的新建、重命名、移动、删除", () => {
  it("L-7 按模板新建，标题是整理后的文件名；同名报 conflict；根层不能建", async () => {
    const { context, read } = await setup({ "docs/a/_index.md": "---\ntitle: A\n---\n" });
    expect(await createDoc(context, "a", " 新 文章 ")).toMatchObject({ path: "a/新-文章.md" });
    expect(await read("a/新-文章.md")).toContain('title: "新-文章"');
    await expect(createDoc(context, "a", "新 文章")).rejects.toMatchObject({ code: "conflict", details: { path: "a/新-文章.md" } });
    await expect(createDoc(context, "", "x")).rejects.toMatchObject({ code: "bad_request" });
    await expect(createDoc(context, "a", " .. ")).rejects.toMatchObject({ code: "bad_request", message: expect.stringContaining("整理后是空的") });
  });

  it("通用规则 5 index 不能当文章名（Hugo 会把整个目录当成一篇文章）；_index 的各种大小写也不行（M5 核查）", async () => {
    const { context } = await setup({ "docs/a/_index.md": "---\ntitle: A\n---\n", "docs/a/x.md": "---\ntitle: X\n---\n" });
    await expect(createDoc(context, "a", "index")).rejects.toThrow(/index 不能当文章名/);
    await expect(createDoc(context, "a", "INDEX")).rejects.toThrow(/index 不能当文章名/);
    await expect(createDoc(context, "a", "_Index")).rejects.toThrow(/_index 是目录页的文件名/);
    await expect(renameDoc(context, "a/x.md", "Index")).rejects.toThrow(/index 不能当文章名/);
  });

  it("M-3 新建时标题、标签、私有、正文一次写好；private 为 false 时模板里的 draft 也去掉；改不了 front matter 时什么都不写（M5 核查）", async () => {
    const { context, read, vaultRoot } = await setup({ "docs/a/_index.md": "---\ntitle: A\n---\n" });
    const withDraft = { ...context, settings: { ...context.settings, articleTemplate: '---\ntitle: "{{title}}"\ndraft: true\n---\n' } };
    const created = await createDoc(withDraft, "a", "新的 想法/一", { title: "新的 想法/一", body: "正文\n", tags: ["想法", "想法"], private: false });
    expect(created.path).toBe("a/新的-想法-一.md");
    const raw = await read(created.path);
    expect(raw).not.toContain("draft");
    expect(raw).toMatch(/title: "?新的 想法\/一"?/);
    expect(raw.match(/想法$/gm)).toHaveLength(1);
    expect(raw.endsWith("---\n正文\n")).toBe(true);
    expect((await readDoc(vaultRoot, created.path)).version).toBe(created.version);
    // 模板写成一行的 {…}：改字段做不了，文件不建
    const inline = { ...context, settings: { ...context.settings, articleTemplate: "---\n{title: x}\n---\n" } };
    await expect(createDoc(inline, "a", "半成品", { title: "半成品", tags: ["t"], private: false })).rejects.toThrow();
    await expect(fs.stat(path.join(vaultRoot, "docs", "a", "半成品.md"))).rejects.toThrow();
    // 模板里没有 front matter：补上一段再写字段
    const bare = { ...context, settings: { ...context.settings, articleTemplate: "" } };
    await createDoc(bare, "a", "无模板", { title: "无模板", private: true });
    expect(await read("a/无模板.md")).toMatch(/^---\n[\s\S]*draft: true[\s\S]*---\n/);
  });

  it("通用规则 8 新建私有文章时写上 draft: true", async () => {
    const { context, read } = await setup({ "docs/inbox/_index.md": "---\ntitle: I\n---\n" });
    await createDoc(context, "inbox", "速记", { private: true });
    expect(await read("inbox/速记.md")).toContain("draft: true");
  });

  it("L-8 重命名改的是文件名；同名报 conflict；只改大小写也行", async () => {
    const { context } = await setup({ "docs/a/b.md": "x", "docs/a/c.md": "y" });
    await expect(renameDoc(context, "a/b.md", "c")).rejects.toMatchObject({ code: "conflict" });
    expect(await renameDoc(context, "a/b.md", "新名字")).toEqual({ path: "a/新名字.md" });
    expect(await renameDoc(context, "a/c.md", "C")).toEqual({ path: "a/C.md" });
    expect((await fs.readdir(path.join(context.vaultRoot, "docs/a"))).sort()).toEqual(["C.md", "新名字.md"]);
  });

  it("L-9 移动到别的目录；原目录不动；目标有同名报 conflict", async () => {
    const { context } = await setup({ "docs/a/b.md": "x", "docs/c/b.md": "y", "docs/d/_index.md": "z" });
    expect(await moveDoc(context, "a/b.md", "a")).toEqual({ path: "a/b.md" });
    await expect(moveDoc(context, "a/b.md", "c")).rejects.toMatchObject({ code: "conflict" });
    expect(await moveDoc(context, "a/b.md", "d")).toEqual({ path: "d/b.md" });
  });

  it("L-10 删除是移到回收站；目录页、首页不能单独删", async () => {
    const { context, trashed } = await setup({ "docs/a/b.md": "x", "docs/a/_index.md": "y" });
    await trashDoc(context, "a/b.md");
    expect(trashed.map((file) => path.basename(file))).toEqual(["b.md"]);
    await expect(trashDoc(context, "a/_index.md")).rejects.toMatchObject({ code: "bad_request" });
  });
});

describe("L-11、L-12 目录", () => {
  it("L-11 新建目录带目录页；同名报 conflict；能建在 docs 第一层", async () => {
    const { context, read } = await setup({ "docs/a/_index.md": "x" });
    expect(await createSection(context, "", "新 目录")).toEqual({ path: "新-目录" });
    expect(await read("新-目录/_index.md")).toBe('---\ntitle: "新 目录"\nweight: 1\n---\n');
    expect(await createSection(context, "a", "子")).toEqual({ path: "a/子" });
    await expect(createSection(context, "a", "子")).rejects.toMatchObject({ code: "conflict" });
  });

  it("L-11 重命名、移动；不能移到自己下面；统计文章和子目录；删除进回收站", async () => {
    const { context, trashed } = await setup({
      "docs/a/_index.md": "x",
      "docs/a/one.md": "1",
      "docs/a/sub/two.md": "2",
      "docs/a/sub/.hidden.md": "h",
      "docs/b/_index.md": "y",
    });
    expect(await sectionStats(context, "a")).toEqual({ articles: 2, sections: 1 });
    await expect(moveSection(context, "a", "a/sub")).rejects.toMatchObject({ code: "bad_request" });
    expect(await moveSection(context, "a", "b")).toEqual({ path: "b/a" });
    expect(await renameSection(context, "b/a", "甲")).toEqual({ path: "b/甲" });
    await trashSection(context, "b/甲");
    expect(trashed.map((file) => path.basename(file))).toEqual(["甲"]);
  });

  it("L-12 只改目录页的这几个字段；没有目录页时新建一个", async () => {
    const { context, read } = await setup({ "docs/a/_index.md": "---\ntitle: A\nspecial: true\n---\n正文\n", "docs/b/x.md": "1" });
    await setSectionProps(context, "a", { flat: true, weight: 5 });
    expect(await read("a/_index.md")).toBe("---\ntitle: A\nspecial: true\nweight: 5\nbookFlatSection: true\n---\n正文\n");
    await setSectionProps(context, "b", { title: "乙", private: true });
    expect(await read("b/_index.md")).toBe('---\ntitle: "乙"\nweight: 1\ndraft: true\n---\n');
  });
});

describe("E-10 插入图片", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

  it("E-10 存入仓库：<文章所在目录>/assets/<文件名>-<时间戳>.<扩展名>，返回相对路径", async () => {
    const { context, read } = await setup({ "docs/a/b.md": "x" });
    const { src } = await insertImage(context, "a/b.md", "截图.PNG", PNG, new Date(2026, 0, 2, 3, 4, 5, 6));
    expect(src).toBe("assets/b-20260102030405006.png");
    expect((await read("a/assets/b-20260102030405006.png")).length).toBeGreaterThan(0);
  });

  it("C-3 图片目录填 . 时和文章放在一起；内嵌时是 data: 地址；不支持的类型报错", async () => {
    const { context } = await setup({ "docs/a/b.md": "x" });
    context.settings.image = { policy: "repo", dir: ".", uploadCommand: "" };
    expect((await insertImage(context, "a/b.md", "x.png", PNG, new Date(2026, 0, 1))).src).toBe("b-20260101000000000.png");
    context.settings.image = { policy: "inline", dir: "assets", uploadCommand: "" };
    expect((await insertImage(context, "a/b.md", "x.gif", PNG)).src).toBe("data:image/gif;base64,iVBORw==");
    await expect(insertImage(context, "a/b.md", "x.exe", PNG)).rejects.toMatchObject({ code: "bad_request" });
  });

  it("C-3 上传命令：取输出里最后一行网址；命令找不到时报 command_not_found", async () => {
    expect(lastUrl("Uploading...\nhttps://a.example/1.png\nhttps://cdn.example/2.png\n")).toBe("https://cdn.example/2.png");
    expect(lastUrl("没有网址")).toBeNull();
    const { context } = await setup({ "docs/a/b.md": "x" });
    const script = path.join(await tempDir("upload"), "upload.mjs");
    await fs.writeFile(script, 'console.log("上传中"); console.log("https://img.example/" + process.argv.at(-1).split(/[\\\\/]/).pop());');
    context.settings.image = { policy: "command", dir: "assets", uploadCommand: `"${process.execPath}" "${script}"` };
    const { src } = await insertImage(context, "a/b.md", "x.png", PNG);
    expect(src).toMatch(/^https:\/\/img\.example\/image-\d+\.png$/);
    context.settings.image.uploadCommand = "sololog-没有这个命令-xyz";
    await expect(insertImage(context, "a/b.md", "x.png", PNG)).rejects.toMatchObject({ code: "command_not_found" });
  });
});
