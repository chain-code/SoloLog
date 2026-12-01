import { promises as fs } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { editFrontMatterInner, joinFile, splitFile, withEol } from "../../src/vault/frontMatterEdit.ts";

const SAMPLE = [
  'title: "旧标题"',
  "weight: 3",
  "# bookToc: true",
  "draft: true",
  "tags:",
  "  - Go",
  "  - 并发",
  "description: 一段摘要 # 行尾注释",
].join("\n");

describe("E-7、L-12 只改 front matter 里的一个字段", () => {
  it("E-7 改标题保留双引号，别的行一字不动", () => {
    const next = editFrontMatterInner(SAMPLE, { title: "新标题" }, "\n");
    expect(next).toBe(SAMPLE.replace('"旧标题"', '"新标题"'));
  });

  it("E-7 改排序、改摘要（行尾注释留着）", () => {
    expect(editFrontMatterInner(SAMPLE, { weight: 10 }, "\n")).toBe(SAMPLE.replace("weight: 3", "weight: 10"));
    expect(editFrontMatterInner(SAMPLE, { description: "新的摘要" }, "\n")).toBe(
      SAMPLE.replace("一段摘要 # 行尾注释", "新的摘要 # 行尾注释"),
    );
  });

  it("E-8 关掉私有就删掉 draft 那一行；打开时加在最后", () => {
    const removed = editFrontMatterInner(SAMPLE, { draft: undefined }, "\n");
    expect(removed).toBe(SAMPLE.replace("draft: true\n", ""));
    expect(editFrontMatterInner(removed, { draft: true }, "\n")).toBe(`${removed}\ndraft: true`);
  });

  it("E-7 列表的值（比如文件里的 tags）：块列表按原来的缩进改；空列表删掉字段；新加时用块列表", () => {
    expect(editFrontMatterInner(SAMPLE, { tags: ["Go", "调度"] }, "\n")).toBe(SAMPLE.replace("  - 并发", "  - 调度"));
    expect(editFrontMatterInner(SAMPLE, { tags: [] }, "\n")).toBe(SAMPLE.replace("tags:\n  - Go\n  - 并发\n", ""));
    expect(editFrontMatterInner("title: a", { tags: ["x", "y"] }, "\n")).toBe("title: a\ntags:\n  - x\n  - y");
    expect(editFrontMatterInner("tags: [a, b]\ntitle: t", { tags: ["c"] }, "\n")).toBe("tags: [c]\ntitle: t");
  });

  it("E-7 一次改几个字段，位置互不影响", () => {
    const next = editFrontMatterInner(SAMPLE, { title: "甲", weight: 1, draft: undefined }, "\n");
    expect(next).toBe(SAMPLE.replace('"旧标题"', '"甲"').replace("weight: 3", "weight: 1").replace("draft: true\n", ""));
  });

  it("E-7 值要加引号时按 YAML 的规则加", () => {
    expect(editFrontMatterInner("title: a", { title: "a: b" }, "\n")).toBe('title: "a: b"');
    expect(editFrontMatterInner("title: 'x'", { title: "it's" }, "\n")).toBe("title: 'it''s'");
  });

  it("E-7 「字段:」后面是空的也能改", () => {
    expect(editFrontMatterInner("title:\nweight: 1", { title: "有了" }, "\n")).toBe("title: 有了\nweight: 1");
  });

  it("E-7 YAML 有错误时不改，报 bad_request", () => {
    expect(() => editFrontMatterInner("title: [a", { title: "b" }, "\n")).toThrow(expect.objectContaining({ code: "bad_request" }));
  });

  /** 改完以后整个文件还要能解析，读出来的字段就是写进去的 */
  function reparsed(inner: string): unknown {
    const document = parseDocument(inner);
    expect(document.errors).toEqual([]);
    return document.toJS();
  }

  it("E-7 多行的摘要写成双引号的一行，不会弄坏 front matter，也不会混进别的换行符", () => {
    const next = editFrontMatterInner('title: "x"\r\nweight: 1', { description: "第一行摘要\n第二行摘要" }, "\r\n");
    expect(next).toBe('title: "x"\r\nweight: 1\r\ndescription: "第一行摘要\\n第二行摘要"');
    expect(reparsed(next)).toMatchObject({ description: "第一行摘要\n第二行摘要" });
    const replaced = editFrontMatterInner("description: 旧的\nweight: 1", { description: "甲\n乙" }, "\n");
    expect(replaced).toBe('description: "甲\\n乙"\nweight: 1');
  });

  it("E-7 流式列表里的值按 YAML 的规则加引号（逗号、方括号、花括号）", () => {
    const next = editFrontMatterInner("tags: [a]", { tags: ["a", "Go,Rust", "x[1]", "a{b}", "中文"] }, "\n");
    expect(next).toBe('tags: [a, "Go,Rust", "x[1]", "a{b}", 中文]');
    expect(reparsed(next)).toEqual({ tags: ["a", "Go,Rust", "x[1]", "a{b}", "中文"] });
  });

  it("E-7 「字段:」后面紧跟注释时，值和注释之间留一个空格", () => {
    expect(editFrontMatterInner("title: # 以后再写", { title: "有了" }, "\n")).toBe("title: 有了 # 以后再写");
    const tags = editFrontMatterInner("tags: # 待定\nweight: 1", { tags: ["a"] }, "\n");
    expect(reparsed(tags)).toEqual({ tags: ["a"], weight: 1 });
  });

  it("E-7 一行的 {…} 写法、带 ... 结束标记的不改，报 bad_request", () => {
    expect(() => editFrontMatterInner("{title: x, draft: true}", { draft: undefined }, "\n")).toThrow(
      expect.objectContaining({ code: "bad_request" }),
    );
    expect(() => editFrontMatterInner("title: x\n...", { weight: 1 }, "\n")).toThrow(expect.objectContaining({ code: "bad_request" }));
  });

  it("X-2 字段名不分大小写：已有 Draft 时改的就是它，不会再加一个 draft", () => {
    expect(editFrontMatterInner("Title: x\nDraft: true", { draft: undefined }, "\n")).toBe("Title: x");
    expect(editFrontMatterInner("Title: x", { title: "y" }, "\n")).toBe("Title: y");
  });
});

describe("E-7 空的 front matter（两行 --- 紧挨着）", () => {
  it("E-8 打开私有后结尾的 --- 单独一行，读回来还是私有；\\r\\n 的文件也一样", () => {
    for (const eol of ["\n", "\r\n"] as const) {
      const split = splitFile(`---${eol}---${eol}正文${eol}`);
      expect(split.inner).toBe("");
      const content = joinFile({ ...split, inner: editFrontMatterInner(split.inner ?? "", { draft: true }, eol) });
      expect(content).toBe(`---${eol}draft: true${eol}---${eol}正文${eol}`);
      const again = splitFile(content);
      expect(again.inner).toBe("draft: true");
      expect(again.body).toBe(`正文${eol}`);
    }
  });
});

describe("E-3 拆分和拼回文件", () => {
  it("E-3 拆开再拼回逐字节不变（含 BOM、\\r\\n、没有 front matter、空的 front matter）", () => {
    for (const content of [
      "---\ntitle: a\n---\n正文\n",
      "﻿---\r\ntitle: a\r\n---\r\n正文\r\n",
      "只有正文\n",
      "---\n---\n正文",
    ]) {
      expect(joinFile(splitFile(content))).toBe(content);
    }
  });

  it("E-3 正文统一用原文件的换行符", () => {
    expect(withEol("a\nb\r\nc", "\r\n")).toBe("a\r\nb\r\nc");
    expect(withEol("a\r\nb", "\n")).toBe("a\nb");
  });
});

const vault = process.env.SOLOLOG_TEST_VAULT;

/** 真实仓库副本的往返测试（M2 的完成标准）：设了 SOLOLOG_TEST_VAULT 才跑 */
describe.skipIf(!vault)("E-3、E-7 真实仓库副本的往返", () => {
  async function markdownFiles(dir: string): Promise<string[]> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const nested = await Promise.all(
      entries.map((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.name.startsWith(".")) return [];
        if (entry.isDirectory()) return markdownFiles(full);
        return entry.name.endsWith(".md") ? [full] : [];
      }),
    );
    return nested.flat();
  }

  it("E-3 每个文件拆开再拼回逐字节不变；只改 weight 时差异只在那一行", async () => {
    const files = await markdownFiles(path.join(vault ?? "", "docs"));
    expect(files.length).toBeGreaterThan(200);
    let edited = 0;
    for (const file of files) {
      const content = await fs.readFile(file, "utf8");
      const split = splitFile(content);
      expect(joinFile(split), file).toBe(content);
      if (split.inner === null) {
        continue;
      }
      let next: string;
      try {
        next = editFrontMatterInner(split.inner, { weight: 777 }, split.eol);
      } catch {
        continue; // YAML 有错误的文件属性面板不可用，不在这里测
      }
      const before = split.inner.split(/\r?\n/);
      const after = next.split(/\r?\n/);
      const changed = after.filter((line, index) => line !== before[index]);
      const lost = before.filter((line) => !after.includes(line));
      expect(changed.every((line) => line === "weight: 777"), `${file}\n${changed.join("\n")}`).toBe(true);
      // 只有一个空行的 front matter，加的字段占了那一行
      expect(lost.every((line) => /^weight:/.test(line) || line === ""), `${file}\n${lost.join("\n")}`).toBe(true);
      // 标题改成它现在的值：逐字节不变（引号风格保留）
      const parsedTitle: unknown = parseDocument(split.inner).get("title");
      if (typeof parsedTitle === "string") {
        expect(editFrontMatterInner(split.inner, { title: parsedTitle }, split.eol), file).toBe(split.inner);
      }
      edited += 1;
    }
    expect(edited).toBeGreaterThan(200);
  });
});
