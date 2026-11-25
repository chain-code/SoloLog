import { parse } from "diff2html";
import { describe, expect, it } from "vitest";
import { textPatch } from "../../src/renderer/components/textPatch.ts";

describe("两段文字的差异（A-7、E-6、P-3）", () => {
  it("中文的名字原样写进补丁（jsdiff 会转成八进制，diff2html 显示成乱码）；内容里像文件头的行不受影响", () => {
    const patch = textPatch("文件里现在的版本", "我的版本", "第一行\n-- a\n", "第一行\n改过的\n");
    expect(patch).toContain("--- 文件里现在的版本\n+++ 我的版本\n");
    expect(patch).not.toMatch(/\\\d{3}/);
    const [file] = parse(patch);
    expect([file?.oldName, file?.newName]).toEqual(["文件里现在的版本", "我的版本"]);
    // 删掉的那行内容是「-- a」，补丁里是「--- a」：只换了文件头那一行
    expect(patch).toContain("\n--- a\n");
  });

  it("P-3 新增的文件：和 /dev/null 比，路径原样", () => {
    const [file] = parse(textPatch("/dev/null", "工具/新文章.md", "", "正文\n"));
    expect(file?.newName).toBe("工具/新文章.md");
    expect(file?.addedLines).toBe(1);
  });
});
