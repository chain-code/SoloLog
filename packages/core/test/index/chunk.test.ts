import { describe, expect, it } from "vitest";
import { analyzeDoc, chunkDoc, MAX_CHUNK_CHARS, resolveDocLink } from "../../src/index/chunk.ts";
import { queryWords, retrievalWords, tokenize, tokenizeQuery } from "../../src/index/tokenize.ts";

const doc = (body: string) => chunkDoc({ path: "a/b.md", title: "文章", body, private: false });

describe("S-1 切词（docs/architecture.md 6.2 节）", () => {
  it("S-1 英文、数字按单词切，转小写；中文按相邻两个字组合，加上每一个字；标点不要；去重", () => {
    expect(tokenize("Go语言的goroutine，GMP模型！")).toEqual(["go", "语言", "言的", "语", "言", "的", "goroutine", "gmp", "模型", "模", "型"]);
    expect(tokenize("，。！ ")).toEqual([]);
    expect(tokenize("区块 区块")).toEqual(["区块", "区", "块"]);
  });

  it("S-1 中文的切法和上下文无关：「第一」在「第一篇」里也能找到；只有一个字时就是这个字", () => {
    expect(tokenize("第一篇")).toEqual(["第一", "一篇", "第", "一", "篇"]);
    expect(tokenize("链")).toEqual(["链"]);
    expect(tokenize("拜占庭容错")).toEqual(["拜占", "占庭", "庭容", "容错", "拜", "占", "庭", "容", "错"]);
  });

  it("S-1 用 . _ 连着的英文词另外拆开（fmt.Println 按 Println 也能搜到）", () => {
    expect(tokenize("调用 fmt.Println 和 max_tokens")).toEqual(expect.arrayContaining(["fmt.println", "fmt", "println", "max_tokens", "max", "tokens"]));
    expect(tokenize("vue.js 写界面")).toEqual(expect.arrayContaining(["vue.js", "vue", "js"]));
  });

  it("S-1 C++、C#、B+ 这类接着符号的写法算一个词（不会把所有写着 c 的文章都搜出来）", () => {
    expect(tokenize("C++ 和 C# 讲 B+树")).toEqual(expect.arrayContaining(["c", "c++", "c#", "b", "b+"]));
    expect(queryWords("B+树")).toEqual([
      { terms: ["b+"], prefix: false },
      { terms: ["树"], prefix: false },
    ]);
    expect(queryWords("Notepad++")).toEqual([{ terms: ["notepad++"], prefix: true }]);
    expect(tokenize("1+1")).toEqual(["1"]);
  });

  it("A-2 问句的切词：丢掉单个汉字（多半是虚词），多字的词两两组合；英文不按前缀；整句只有单字时保留", () => {
    const words = retrievalWords("拜占庭容错的共识算法是怎么回事？Raft 呢");
    expect(words.flatMap((word) => word.terms)).not.toContain("的共");
    expect(words).toContainEqual({ terms: ["共识"], prefix: false });
    expect(words).toContainEqual({ terms: ["raft"], prefix: false });
    expect(words.every((word) => word.terms.every((term) => [...term].length > 1 || /[a-z0-9]/.test(term)))).toBe(true);
    expect(retrievalWords("锁")).toEqual([{ terms: ["锁"], prefix: false }]);
    expect(retrievalWords("？！")).toEqual([]);
  });

  it("A-2 问句的切词：虚词不算（不然命中 how、does 的片段排到前面），重复的只算一次；长问题最多 32 个词；全是虚词时照常用", () => {
    const english = retrievalWords("how does the raft algorithm elect a leader").map((word) => word.terms.join(" "));
    expect(english).toEqual(["raft", "algorithm", "elect", "leader"]);
    const chinese = retrievalWords("Raft 是如何选举 leader 的？Raft 选举").map((word) => word.terms.join(" "));
    expect(chinese).not.toContain("如何");
    expect(chinese.filter((term) => term === "raft")).toHaveLength(1);
    expect(chinese).toContain("leader");
    const long = retrievalWords(Array.from({ length: 3000 }, (_, index) => `word${index}`).join(" "));
    expect(long).toHaveLength(32);
    expect(retrievalWords("what is it").map((word) => word.terms.join(" "))).toEqual(["what", "is", "it"]);
  });

  it("S-1 查询的词：单独的一个字就找这个字（每个字都入了索引）；最后一个英文词按前缀找，只有一个字母的不按前缀", () => {
    expect(queryWords("分布式 锁")).toEqual([
      { terms: ["分布", "布式"], prefix: false },
      { terms: ["锁"], prefix: false },
    ]);
    expect(queryWords("锁 Redis")).toEqual([
      { terms: ["锁"], prefix: false },
      { terms: ["redis"], prefix: true },
    ]);
    expect(queryWords("Redis 锁")).toEqual([
      { terms: ["redis"], prefix: false },
      { terms: ["锁"], prefix: false },
    ]);
    expect(queryWords("s")).toEqual([{ terms: ["s"], prefix: false }]);
    expect(queryWords("向量数据库")).toEqual([
      { terms: ["向量"], prefix: false },
      { terms: ["数据", "据库"], prefix: false },
    ]);
    expect(queryWords("，。")).toEqual([]);
  });

  it("S-1 查询只在词内组合，不跨词：文章里分开写的词也能搜到；单个字的词并到相邻的词里", () => {
    expect(tokenizeQuery("向量数据库")).toEqual(["向量", "数据", "据库"]);
    expect(tokenizeQuery("第一篇")).toEqual(["第一", "一篇"]);
    expect(tokenizeQuery("区块链")).toEqual(["区块", "块链"]);
    expect(tokenizeQuery("Go 并发")).toEqual(["go", "并发"]);
    expect(tokenizeQuery("链")).toEqual(["链"]);
    // 查询的每个词都在文章的切法里
    const doc = new Set(tokenize("讲向量入库时顺便说说数据库的选择，还有区块链和第一篇笔记"));
    for (const query of ["向量数据库", "区块链", "第一篇", "第一"]) {
      expect(tokenizeQuery(query).every((token) => doc.has(token)), query).toBe(true);
    }
  });
});

describe("S-1 片段（docs/architecture.md 6.1 节）", () => {
  it("S-1 按一到三级标题切；第一个标题之前是第一段；四级标题不切开", () => {
    const chunks = doc("前言。\n\n# 一级 **粗体**\n\n正文 `code` [链接](x.md)\n\n## 二级\n\n#### 四级\n\n内容\n");
    expect(chunks.map((chunk) => [chunk.heading, chunk.text])).toEqual([
      ["", "前言。"],
      ["一级 粗体", "正文 code 链接"],
      ["二级", "四级\n\n内容"],
    ]);
    expect(chunks.map((chunk) => chunk.id)).toEqual(["a/b.md#0", "a/b.md#1", "a/b.md#2"]);
  });

  it("S-1 代码块里的 # 不算标题；代码、图片说明留在文字里", () => {
    const chunks = doc("## 用法\n\n```go\n# 不是标题\nfunc main() {}\n```\n\n![架构图](assets/a.png)\n");
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe("# 不是标题\nfunc main() {}\n\n架构图");
  });

  it("S-1 同名的标题记第几个（界面按它找锚点）；没有正文的小节也留一个片段", () => {
    const chunks = doc("## 小结\n\n一\n\n## 其他\n\n## 小结\n\n二\n");
    expect(chunks.map((chunk) => [chunk.heading, chunk.headingNo, chunk.text])).toEqual([
      ["小结", 1, "一"],
      ["其他", 1, ""],
      ["小结", 2, "二"],
    ]);
  });

  it("S-1 超过 1500 字的片段按段落再切，单个段落太长时硬切", () => {
    const paragraph = "字".repeat(900);
    const chunks = doc(`## 长\n\n${paragraph}\n\n${paragraph}\n\n${"长".repeat(MAX_CHUNK_CHARS + 10)}\n`);
    expect(chunks.every((chunk) => chunk.text.length <= MAX_CHUNK_CHARS)).toBe(true);
    expect(chunks.every((chunk) => chunk.heading === "长" && chunk.headingNo === 1)).toBe(true);
    expect(chunks.map((chunk) => chunk.text.length)).toEqual([900, 900, MAX_CHUNK_CHARS, 10]);
  });

  it("S-1 只有 front matter 的文章（目录页）也有一个空片段：按文章标题能搜到", () => {
    expect(doc("")).toEqual([expect.objectContaining({ id: "a/b.md#0", docTitle: "文章", heading: "", text: "" })]);
    expect(doc("\n\n")).toHaveLength(1);
  });

  it("S-4 标题里的链接也算；文件名里的 # 编码成 %23 的也认得", () => {
    const { links } = analyzeDoc({ path: "a/b.md", title: "文章", body: "## 参见 [另一篇](other.md)\n\n[C#](C%23.md)\n", private: false });
    expect(links.sort()).toEqual(["a/C#.md", "a/other.md"]);
    expect(resolveDocLink("a/b.md", "%E4%B8%AD%E6%96%87.md")).toBe("a/中文.md");
  });

  it("A-8 片段的哈希随送去生成向量的三样变：文章标题、小节标题、文字；路径、私有标记不算", () => {
    const [first] = doc("## 甲\n\n内容\n");
    const [moved] = chunkDoc({ path: "x/y.md", title: "文章", body: "## 甲\n\n内容\n", private: true });
    const [retitled] = chunkDoc({ path: "a/b.md", title: "别的标题", body: "## 甲\n\n内容\n", private: false });
    const [changed] = doc("## 甲\n\n内容改了\n");
    expect(first?.hash).toBe(moved?.hash);
    expect(first?.hash).not.toBe(retitled?.hash);
    expect(first?.hash).not.toBe(changed?.hash);
  });
});
