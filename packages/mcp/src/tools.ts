import type { McpServer } from "@modelcontextprotocol/server";
import { type Core, type Doc, type DocPropsPatch, errorMessage, isAppError, type SearchHit, type TreeNode } from "@sololog/core";
import { z } from "zod";

/** 工具的返回：给模型看的文本；isError 为真时是失败的原因和下一步（docs/architecture.md 4.4 节） */
interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

/** 搜索、标签要等索引建好，最多等这么久 */
const INDEX_WAIT_MS = 30_000;
const SEARCH_LIMIT_DEFAULT = 10;
const SEARCH_LIMIT_MAX = 50;
/**
 * 一次返回的文字最多这么多字：Claude Code 默认只收 2.5 万 token 的工具输出，中文大约一个字一个 token，留些余量。
 * 3000 篇时整棵目录树有 14 万字（M5 核查）。
 */
const MAX_OUTPUT_CHARS = 20_000;

/** 参数的长度上限（M5 核查：10 万字的路径、2 万字的查询会把错误文字撑大、卡住主线程） */
const pathParam = z.string().max(2048);
const queryParam = z.string().trim().min(1).max(500);

function text(value: string): ToolResult {
  return { content: [{ type: "text", text: value }] };
}

function failureText(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** 失败的结果：写明原因和下一步，模型看得到（不是协议错误） */
function failure(error: unknown): ToolResult {
  let message = errorMessage(error, "出错了");
  if (isAppError(error)) {
    const version = typeof error.details?.version === "string" ? error.details.version : null;
    const existing = typeof error.details?.path === "string" ? error.details.path : null;
    if (error.details?.frontMatter) {
      // 外部工具没法改 front matter 的写法：说清楚能做什么（M5 复核）
      message = `这篇的 front matter 外部工具改不了（${error.message}）。只改正文可以（不带 title、tags、private）；要改属性，先在编辑器里把 front matter 改成每个字段一行。`;
    } else if (error.code === "conflict" && version) {
      message = `版本号已变：文件在你读过之后被改过。请先 read_note 重新读（看看改了什么），再带上新的版本号改。\n现在的版本号：${version}`;
    } else if (error.code === "conflict" && existing) {
      message = `这个目录里已经有同名的文章：${existing}。换一个标题；要改那篇的话，先 read_note 再用 update_note。`;
    } else if (error.code === "not_found") {
      message = `${error.message}（路径相对 docs/，可以先用 list_tree 看看有哪些）`;
    }
  }
  return failureText(message);
}

/** 进行中的写入（新建、修改）：退出前等它们写完，不在写到一半时退出（M5 核查） */
const pendingWrites = new Set<Promise<unknown>>();

/** 等进行中的写入做完，最多等 timeoutMs */
export async function waitForPendingWrites(timeoutMs: number): Promise<void> {
  if (pendingWrites.size === 0) {
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...pendingWrites]),
    new Promise((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    }),
  ]);
  clearTimeout(timer);
}

/** 包一层：core 报的错变成失败的结果；写入的登记进 pendingWrites */
function guarded<Args>(run: (args: Args) => Promise<ToolResult>, options: { write?: boolean } = {}): (args: Args) => Promise<ToolResult> {
  return async (args) => {
    const task = run(args).catch((error: unknown) => failure(error));
    if (options.write) {
      pendingWrites.add(task);
      void task.finally(() => pendingWrites.delete(task));
    }
    return task;
  };
}

/** 等索引建好；等不到时返回说明（建立中的进度、出错的原因），建好了返回 null */
async function waitForIndex(core: Core): Promise<ToolResult | null> {
  const deadline = Date.now() + INDEX_WAIT_MS;
  for (;;) {
    const status = await core.search.status();
    if (status.ready) {
      return status.error ? failureText(`建立索引时出错：${status.error}`) : null;
    }
    if (Date.now() > deadline) {
      return failureText(`索引还在建立（已处理 ${status.done}/${status.total}），稍后再试`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function sameName(left: string, right: string): boolean {
  return left.normalize("NFC").toLowerCase() === right.normalize("NFC").toLowerCase();
}

/** 目录参数：相对 docs/，去掉两头的 /；空的算没给 */
function cleanDir(dir: string | undefined): string {
  return (dir ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}

function findSection(nodes: TreeNode[], dir: string): TreeNode | undefined {
  for (const node of nodes) {
    if (node.type === "section" && node.path !== undefined && sameName(node.path, dir)) {
      return node;
    }
    const found = node.children ? findSection(node.children, dir) : undefined;
    if (found) {
      return found;
    }
  }
  return undefined;
}

/**
 * 在目录树里找目录（M5 核查）：不分大小写（Windows、macOS 的文件系统不分），返回树里真实的写法。
 * 目录树里没有的（不存在、以 . 开头的、只放图片的）都算没有：外部工具只能在看得见的目录里新建。
 * 内存里的树靠文件监听更新，监听漏了事件（网络盘）时刚建的目录会找不到：找不到就重扫一次再判断（M5 复核）。
 */
async function resolveSection(core: Core, dir: string): Promise<TreeNode | null> {
  return findSection(await core.vault.tree(), dir) ?? findSection(await core.vault.tree(true), dir) ?? null;
}

function noSuchSection(dir: string): ToolResult {
  return failureText(`没有这个目录：${dir}（路径相对 docs/；用 list_tree 看有哪些目录）`);
}

function privateMark(isPrivate: boolean | undefined): string {
  return isPrivate ? "（私有）" : "";
}

function formatHit(hit: SearchHit): string {
  const lines = [`## ${hit.title}${privateMark(hit.private)}`, `路径：${hit.path}`];
  for (const section of hit.sections) {
    if (section.heading || section.snippet) {
      lines.push(`- ${section.heading ? `§ ${section.heading}：` : ""}${section.snippet}`);
    }
  }
  return lines.join("\n");
}

function formatTree(nodes: TreeNode[], depth = 0): string[] {
  return nodes.flatMap((node) => {
    const indent = "  ".repeat(depth);
    if (node.type === "section") {
      return [`${indent}- ${node.path ?? ""}/ — ${node.title}${privateMark(node.private)}`, ...formatTree(node.children ?? [], depth + 1)];
    }
    return [`${indent}- ${node.path ?? ""} — ${node.title}${privateMark(node.private)}`];
  });
}

function countArticles(nodes: TreeNode[]): number {
  return nodes.reduce((sum, node) => sum + (node.type === "section" ? countArticles(node.children ?? []) : 1), 0);
}

/** 太长时只列目录（带文章数）：3000 篇的仓库整棵树放不下 */
function formatSections(nodes: TreeNode[], depth = 0): string[] {
  return nodes.flatMap((node) =>
    node.type === "section"
      ? [
          `${"  ".repeat(depth)}- ${node.path ?? ""}/ — ${node.title}${privateMark(node.private)}（${countArticles(node.children ?? [])} 篇）`,
          ...formatSections(node.children ?? [], depth + 1),
        ]
      : [],
  );
}

/** 按行截到 MAX_OUTPUT_CHARS 以内；截掉了就加一行说明（more 给出还有多少、怎么看全） */
function capLines(lines: string[], more: (rest: number) => string): string[] {
  const kept: string[] = [];
  let size = 0;
  for (const line of lines) {
    if (size + line.length + 1 > MAX_OUTPUT_CHARS) {
      kept.push(more(lines.length - kept.length));
      break;
    }
    kept.push(line);
    size += line.length + 1;
  }
  return kept;
}

/** 搜索结果按篇截：放得下几篇列几篇，第一行写明一共找到多少、列了多少（M5 复核） */
function formatHits(hits: SearchHit[]): string {
  const blocks: string[] = [];
  let size = 0;
  for (const hit of hits) {
    const block = formatHit(hit);
    if (blocks.length > 0 && size + block.length + 2 > MAX_OUTPUT_CHARS) {
      break;
    }
    blocks.push(block);
    size += block.length + 2;
  }
  const header =
    blocks.length < hits.length
      ? `找到 ${hits.length} 篇（按相关度排），太长只列出前 ${blocks.length} 篇；用 limit 或 dir 缩小范围：`
      : `找到 ${hits.length} 篇（按相关度排）：`;
  return `${header}\n\n${blocks.join("\n\n")}`;
}

function formatDoc(doc: Doc, readOnly: boolean): string {
  const kind = doc.kind === "home" ? "首页" : doc.kind === "section" ? "目录页" : "文章";
  const lines = [
    `标题：${doc.title}`,
    `路径：${doc.path || "（首页）"}`,
    `类型：${kind}${doc.kind === "article" || readOnly ? "" : "（外部工具只能读，不能改）"}`,
    // 版本号单独占到行尾，免得和后面的说明粘在一起被当成版本号的一部分
    `版本号：${doc.version}`,
    `私有：${doc.props.private ? "是（不会发布到博客）" : "否"}`,
    `标签：${doc.props.tags.length > 0 ? doc.props.tags.join("、") : "无"}`,
  ];
  if (doc.props.date) lines.push(`日期：${doc.props.date}`);
  if (doc.props.description) lines.push(`摘要：${doc.props.description}`);
  if (doc.frontMatterError) lines.push(`注意：front matter 解析失败（${doc.frontMatterError}）`);
  if (doc.kind === "article" && !readOnly) lines.push("（改这篇时，把上面的版本号原样交给 update_note）");
  return `${lines.join("\n")}\n\n---\n\n${doc.body}`;
}

function isSectionPath(docPath: string): boolean {
  return sameName(docPath.replace(/\\/g, "/").split("/").pop() ?? "", "_index.md");
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

/**
 * 登记 MCP 的工具（M-2、M-3，docs/architecture.md 4.4 节）。readOnly 时只登记读的四个（M-4）。
 * 没有删除、移动、重命名；不能写首页、目录页；目标目录必须是目录树里已有的目录。
 */
export function registerTools(server: McpServer, core: Core, options: { readOnly: boolean }): void {
  server.registerTool(
    "search_notes",
    {
      title: "搜索文章",
      description: "按关键字全文搜索知识库里的文章（标题和正文）。多个词用空格隔开，都要包含。返回标题、路径、命中的小节和上下文、是否私有。",
      inputSchema: z.object({
        query: queryParam.describe("关键字；多个词用空格隔开"),
        dir: pathParam.optional().describe("只搜这个目录下的，相对 docs/，例如「区块链/Fabric」"),
        limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe(`最多返回几篇，默认 ${SEARCH_LIMIT_DEFAULT}，最多 ${SEARCH_LIMIT_MAX}`),
      }),
      annotations: READ_ONLY,
    },
    guarded(async ({ query, dir, limit }) => {
      const scope = cleanDir(dir);
      const section = scope ? await resolveSection(core, scope) : null;
      if (scope && !section?.path) {
        return noSuchSection(scope);
      }
      const waiting = await waitForIndex(core);
      if (waiting) {
        return waiting;
      }
      // 限定目录交给索引，在排序、截断之前筛（M5 核查：先取一批再筛，常见词会漏掉目录里的大部分文章）
      const hits = await core.search.fulltext(query, limit ?? SEARCH_LIMIT_DEFAULT, section?.path ? { dir: section.path } : {});
      if (hits.length === 0) {
        return text(section?.path ? `「${section.path}」目录下没有找到相关文章` : "没有找到相关文章");
      }
      return text(formatHits(hits));
    }),
  );

  server.registerTool(
    "read_note",
    {
      title: "读一篇文章",
      description: options.readOnly
        ? "读一篇文章（或目录页、首页）：标题、标签、是否私有等属性和正文。"
        : "读一篇文章（或目录页、首页）：标题、标签、是否私有等属性，正文，以及版本号（改文章时要带上）。",
      inputSchema: z.object({
        path: pathParam.describe("路径，相对 docs/（search_notes、list_tree 给的）；首页是空串"),
      }),
      annotations: READ_ONLY,
    },
    guarded(async ({ path }) => text(formatDoc(await core.vault.readDoc(path.trim()), options.readOnly))),
  );

  server.registerTool(
    "list_tree",
    {
      title: "目录树",
      description: "知识库的目录树：目录和文章的路径、标题、是否私有。可以只列某个目录下的；整棵树太大时只列目录和各自的文章数。",
      inputSchema: z.object({
        dir: pathParam.optional().describe("只列这个目录下的，相对 docs/；不给就列全部"),
      }),
      annotations: READ_ONLY,
    },
    guarded(async ({ dir }) => {
      const tree = await core.vault.tree();
      const scope = cleanDir(dir);
      const section = scope ? findSection(tree, scope) : undefined;
      if (scope && !section) {
        return noSuchSection(scope);
      }
      const nodes = section ? (section.children ?? []) : tree;
      const header = [
        `目录树${section?.path ? `：${section.path}/` : ""}（路径相对 docs/，目录以 / 结尾）`,
        "标「私有」的文章不会发布到博客；目录标「私有」只是目录页私有，里面没标私有的文章照样发布。",
      ];
      let lines = formatTree(nodes);
      if (lines.join("\n").length > MAX_OUTPUT_CHARS) {
        header.push(`文章太多（${countArticles(nodes)} 篇），这里只列目录和各自的文章数；用 dir 参数列某个目录下的文章。`);
        lines = formatSections(nodes);
      }
      const capped = capLines(lines, (rest) => `（还有 ${rest} 行没列出：用 dir 参数列某个目录下的）`);
      return text([...header, ...(lines.length > 0 ? capped : ["（空的）"])].join("\n"));
    }),
  );

  server.registerTool(
    "list_tags",
    {
      title: "全部标签",
      description: "知识库里的全部标签和各自的文章数，多的在前。",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    guarded(async () => {
      const waiting = await waitForIndex(core);
      if (waiting) {
        return waiting;
      }
      const tags = await core.meta.tags();
      if (tags.length === 0) {
        return text("还没有文章用标签");
      }
      const lines = capLines(
        tags.map((tag) => `- ${tag.tag}（${tag.count}）`),
        (rest) => `（还有 ${rest} 个用得少的标签没列出）`,
      );
      return text(["标签（文章数）：", ...lines].join("\n"));
    }),
  );

  if (options.readOnly) {
    return;
  }

  server.registerTool(
    "create_note",
    {
      title: "新建文章",
      description:
        "在已有的目录里新建一篇文章：文件名按标题整理，front matter 按文章模板生成，再写进标题、正文、标签。默认私有（不会发布到博客）。目录必须是目录树里已有的，不能建在根层。",
      inputSchema: z.object({
        dir: pathParam.min(1).describe("放在哪个目录，相对 docs/（必须已经存在）"),
        title: z.string().trim().min(1).max(200).describe("标题"),
        body: z.string().max(1_000_000).describe("正文（Markdown，不含 front matter）"),
        tags: z.array(z.string().trim().min(1).max(100)).max(20).optional().describe("标签"),
        private: z.boolean().optional().describe("是否私有；默认 true"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guarded(
      async ({ dir, title, body, tags, private: isPrivate }) => {
        const scope = cleanDir(dir);
        const section = scope ? await resolveSection(core, scope) : null;
        if (!section?.path) {
          return scope ? noSuchSection(scope) : failureText("文章要建在某个目录里，不能建在根层");
        }
        const priv = isPrivate ?? true;
        // 标题、标签、私有、正文在内存里拼好一次写入（M5 核查：分几步写，中途失败会留下半成品）
        const created = await core.vault.createDoc(section.path, title, {
          title,
          body,
          private: priv,
          ...(tags && tags.length > 0 ? { tags } : {}),
        });
        return text(`已新建：${created.path}\n标题：${title}\n私有：${priv ? "是" : "否"}\n版本号：${created.version}`);
      },
      { write: true },
    ),
  );

  server.registerTool(
    "update_note",
    {
      title: "修改文章",
      description:
        "改一篇文章的正文、标题、标签、是否私有（只改给了的）。必须带上 read_note 读到的版本号：文件在那之后被改过就拒绝，返回现在的版本号。改正文时 front matter 保留；不能改首页、目录页。",
      inputSchema: z.object({
        path: pathParam.min(1).describe("文章路径，相对 docs/"),
        version: z.string().min(1).max(64).describe("read_note 读到的版本号"),
        body: z.string().max(1_000_000).optional().describe("新的正文（Markdown，不含 front matter），整篇换掉"),
        title: z.string().trim().min(1).max(200).optional().describe("新的标题"),
        tags: z.array(z.string().trim().min(1).max(100)).max(20).optional().describe("新的标签，整个换掉（空的就是删掉全部标签）"),
        private: z.boolean().optional().describe("是否私有"),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    guarded(
      async ({ path, version, body, title, tags, private: isPrivate }) => {
        const patch: DocPropsPatch = {
          ...(title !== undefined ? { title } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(isPrivate !== undefined ? { private: isPrivate } : {}),
        };
        if (body === undefined && Object.keys(patch).length === 0) {
          return failureText("没有要改的：body、title、tags、private 至少给一项");
        }
        // 目录页的文件名不分大小写地拦（M5 核查：写成 _INDEX.md 能绕过）；core 也按真实文件名判断
        if (!path.trim() || isSectionPath(path)) {
          return failureText("只能改文章，不能改首页、目录页");
        }
        const doc = await core.vault.readDoc(path.trim());
        if (doc.kind !== "article") {
          return failureText("只能改文章，不能改首页、目录页");
        }
        // 正文、属性一次写入：要么都改了，要么都没改（M5 核查）
        const saved = await core.vault.updateDoc(
          doc.path,
          { ...(body !== undefined ? { body } : {}), ...(Object.keys(patch).length > 0 ? { patch } : {}) },
          version,
        );
        return text(`已修改：${doc.path}\n版本号：${saved.version}`);
      },
      { write: true },
    ),
  );
}
