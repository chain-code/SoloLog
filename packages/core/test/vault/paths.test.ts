import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppError } from "../../src/contract/errors.ts";
import { resolveVaultAsset } from "../../src/vault/assets.ts";
import { imageContentType, isMarkdownPath, isInsideRoot, normalizeRelPath } from "../../src/vault/paths.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);

describe("K-4 文件类型白名单", () => {
  it("K-4 允许 Markdown 和 Marko 用到的图片类型", () => {
    expect(isMarkdownPath("article.MD")).toBe(true);
    expect(imageContentType("article.md")).toBeNull();
    const cases: Array<[string, string]> = [
      ["image.svg", "image/svg+xml"],
      ["image.png", "image/png"],
      ["image.JPG", "image/jpeg"],
      ["image.jpeg", "image/jpeg"],
      ["image.gif", "image/gif"],
      ["image.webp", "image/webp"],
      ["image.bmp", "image/bmp"],
      ["image.avif", "image/avif"],
    ];
    for (const [file, expected] of cases) {
      expect(imageContentType(file)).toBe(expected);
    }
  });

  it("K-4 拒绝白名单以外的类型", () => {
    for (const file of ["script.js", "page.html", "archive.zip", "secret", "image.ico", "a.constructor"]) {
      expect(imageContentType(file)).toBeNull();
      expect(isMarkdownPath(file)).toBe(false);
    }
  });
});

describe("通用规则 4 路径整理", () => {
  it("通用规则 4 反斜杠换成斜杠，去掉开头的斜杠", () => {
    expect(normalizeRelPath("\\编程语言\\Go\\a.md")).toBe("编程语言/Go/a.md");
    expect(normalizeRelPath("//a/b.md")).toBe("a/b.md");
    expect(normalizeRelPath("  a/b.md ")).toBe("a/b.md");
  });

  it("通用规则 4 拒绝空段、.、..、盘符和备用数据流", () => {
    for (const value of ["a//b.md", "./a.md", "a/../b.md", "..", "C:/x.md", "a/b.md:stream", "a/\0.md"]) {
      expect(() => normalizeRelPath(value), value).toThrow(AppError);
    }
  });

  it("通用规则 4 空串只在允许时通过", () => {
    expect(() => normalizeRelPath("")).toThrow(AppError);
    expect(normalizeRelPath(" / ", { allowEmpty: true })).toBe("");
  });

  it("通用规则 4 判断在不在根目录里", () => {
    const root = path.resolve("/vault/docs");
    expect(isInsideRoot(root, path.join(root, "a.md"))).toBe(true);
    expect(isInsideRoot(root, root)).toBe(true);
    expect(isInsideRoot(root, path.resolve("/vault/docs-other/a.md"))).toBe(false);
    expect(isInsideRoot(root, path.resolve("/vault/a.md"))).toBe(false);
  });
});

describe("K-4 资源的真实位置", () => {
  async function vaultWithDocs(): Promise<{ vault: string; docs: string }> {
    const vault = await tempDir("assets");
    const docs = path.join(vault, "docs");
    await fs.mkdir(docs, { recursive: true });
    return { vault, docs };
  }

  it("K-4 读嵌套目录里的图片", async () => {
    const { vault, docs } = await vaultWithDocs();
    const imageDir = path.join(docs, "chapter", "assets");
    await fs.mkdir(imageDir, { recursive: true });
    const image = path.join(imageDir, "cover.WEBP");
    await fs.writeFile(image, "image");

    const resolved = await resolveVaultAsset(vault, "docs/chapter/assets/cover.WEBP");
    expect(resolved.file).toBe(await fs.realpath(image));
    expect(resolved.contentType).toBe("image/webp");
  });

  it("K-4 拒绝路径穿越和目录", async () => {
    const { vault, docs } = await vaultWithDocs();
    await fs.mkdir(path.join(docs, "folder.png"));
    for (const value of ["docs/../outside.png", "docs/images/../outside.png", "docs\\..\\outside.png"]) {
      await expect(resolveVaultAsset(vault, value), value).rejects.toMatchObject({ code: "bad_request" });
    }
    await expect(resolveVaultAsset(vault, "docs/folder.png")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("K-4 拒绝经目录链接读取 docs 外的图片", async () => {
    const { vault, docs } = await vaultWithDocs();
    const outside = path.join(vault, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "picture.png"), "outside");
    await fs.symlink(outside, path.join(docs, "images"), process.platform === "win32" ? "junction" : "dir");
    await expect(resolveVaultAsset(vault, "docs/images/picture.png")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("K-4 拒绝指向 docs 外的图片文件链接", async (context) => {
    const { vault, docs } = await vaultWithDocs();
    const outside = path.join(vault, "outside.png");
    await fs.writeFile(outside, "outside");
    try {
      await fs.symlink(outside, path.join(docs, "linked.png"), "file");
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      context.skip();
    }
    await expect(resolveVaultAsset(vault, "docs/linked.png")).rejects.toMatchObject({ code: "bad_request" });
  });

  it("K-4 只放行 docs 目录下的图片", async () => {
    const { vault, docs } = await vaultWithDocs();
    await fs.writeFile(path.join(docs, "a.md"), "# a");
    await fs.writeFile(path.join(vault, "top.png"), "png");
    await expect(resolveVaultAsset(vault, "docs/a.md")).rejects.toMatchObject({ code: "bad_request" });
    await expect(resolveVaultAsset(vault, "top.png")).rejects.toMatchObject({ code: "bad_request" });
    await expect(resolveVaultAsset(vault, "docs/missing.png")).rejects.toMatchObject({ code: "not_found" });
  });
});
