import MarkdownIt, { type Token } from "markdown-it";

/** 一个片段最多这么多字，超过的按空行（段落）再切（docs/architecture.md 6.1 节） */
export const MAX_CHUNK_CHARS = 1500;

/** 全文索引、问答的检索都以片段为单位 */
export interface Chunk {
  /** <文章路径>#<序号> */
  id: string;
  /** 相对 docs/ 的文章路径 */
  path: string;
  docTitle: string;
  /** 所在小节的标题（一到三级）；第一个标题之前的内容为空串 */
  heading: string;
  /** 第几个这个文字的标题（从 1 开始；没有标题时为 0）：界面按它在 Marko 的大纲里找锚点 */
  headingNo: number;
  /** 纯文字：Markdown 的标记去掉了，代码块、行内代码、图片的说明保留 */
  text: string;
  private: boolean;
}

export interface ChunkInput {
  path: string;
  title: string;
  /** 正文（不含 front matter） */
  body: string;
  private: boolean;
}

const markdown = new MarkdownIt({ html: true });

/** 行内的纯文字：文字、行内代码、图片说明；换行保留 */
function inlineText(token: Token): string {
  return (token.children ?? [])
    .map((child) => {
      switch (child.type) {
        case "text":
        case "code_inline":
        case "image":
          return child.content;
        case "softbreak":
        case "hardbreak":
          return "\n";
        default:
          return "";
      }
    })
    .join("");
}

function blockText(token: Token): string | null {
  switch (token.type) {
    case "inline":
      return inlineText(token);
    case "fence":
    case "code_block":
      return token.content.replace(/\n$/, "");
    case "html_block":
      return token.content.replace(/<[^>]*>/g, " ").trim();
    default:
      return null;
  }
}

interface Section {
  heading: string;
  blocks: string[];
}

/** 把一个小节的段落拼成不超过 MAX_CHUNK_CHARS 字的几段；单个段落太长时硬切 */
function pack(blocks: string[]): string[] {
  const pieces = blocks.flatMap((block) => {
    const result: string[] = [];
    for (let start = 0; start < block.length; start += MAX_CHUNK_CHARS) {
      result.push(block.slice(start, start + MAX_CHUNK_CHARS));
    }
    return result;
  });
  const parts: string[] = [];
  let current = "";
  for (const piece of pieces) {
    if (current && current.length + 2 + piece.length > MAX_CHUNK_CHARS) {
      parts.push(current);
      current = "";
    }
    current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current.trim()) {
    parts.push(current);
  }
  return parts;
}

/**
 * 按一到三级标题把文章切成片段（S-1、docs/architecture.md 6.1 节）：标题由 markdown-it 解析出来，
 * 代码块里的 # 不算；第一个标题之前的内容是第一段（小节标题为空）；超过 1500 字的按段落再切。
 * 没有正文的小节也留一个片段（只有标题），标题本身能搜到；整篇一个片段都没有（只有 front matter 的文章、目录页）时
 * 留一个空片段，按文章标题能搜到。
 */
export function chunkDoc(input: ChunkInput): Chunk[] {
  const tokens = markdown.parse(input.body, {});
  const sections: Section[] = [{ heading: "", blocks: [] }];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) {
      continue;
    }
    if (token.type === "heading_open" && ["h1", "h2", "h3"].includes(token.tag)) {
      const inline = tokens[index + 1];
      sections.push({ heading: inline ? inlineText(inline).trim() : "", blocks: [] });
      index += 1;
      continue;
    }
    const text = blockText(token);
    if (text) {
      sections.at(-1)?.blocks.push(text);
    }
  }

  const seen = new Map<string, number>();
  const chunks: Chunk[] = [];
  for (const section of sections) {
    let headingNo = 0;
    if (section.heading) {
      headingNo = (seen.get(section.heading) ?? 0) + 1;
      seen.set(section.heading, headingNo);
    }
    const parts = pack(section.blocks);
    if (parts.length === 0 && !section.heading) {
      continue;
    }
    for (const text of parts.length > 0 ? parts : [""]) {
      chunks.push({
        id: `${input.path}#${chunks.length}`,
        path: input.path,
        docTitle: input.title,
        heading: section.heading,
        headingNo,
        text,
        private: input.private,
      });
    }
  }
  if (chunks.length === 0) {
    chunks.push({ id: `${input.path}#0`, path: input.path, docTitle: input.title, heading: "", headingNo: 0, text: "", private: input.private });
  }
  return chunks;
}
