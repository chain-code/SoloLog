import { AppError } from "../contract/errors.ts";
import type { Doc, DocPropsPatch, TreeNode } from "../contract/vault.ts";
import type { SearchHit } from "../contract/search.ts";
import { queryWords } from "../index/tokenize.ts";
import { articleTree, privateDocRoot, readableMarkdown, type ArticleWrites } from "../library/authorized.ts";
import type { McpScope } from "./access.ts";

function denied(): never {
  throw new AppError("not_found", "未找到可读取的文章或目录，请向本人核实 MCP 读取范围");
}

/** 先剪去私有目录及其子树，路径、标题、计数和索引均使用同一组可见项目。 */
function visible(nodes: TreeNode[]): TreeNode[] {
  return nodes.filter(node => !node.private).map(node => node.children ? { ...node, children: visible(node.children) } : node);
}

function flatten(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap(item => [item, ...flatten(item.children ?? [])]);
}

function includes(nodes: TreeNode[], key: string, directory: boolean) {
  return flatten(nodes).some(item => directory
    ? item.type === "section" && item.path === key
    : (item.type === "article" ? item.path : item.indexPath) === key);
}

async function ensure(root: string, scope: McpScope, key: string, directory: boolean) {
  await scope.verify();
  if (!scope.read.includes("article")) denied();
  if (scope.includePrivate) return;
  if (await privateDocRoot(root)) denied();
  const tree = visible(await articleTree(root));
  if (key && !includes(tree,key,directory)) denied();
  return flatten(tree).flatMap(node=>node.path && node.type==="article" ? [node.path] : []);
}

function writable(scope: McpScope, requested?: boolean) {
  if (!scope.write) denied();
  if (requested === false && !scope.publish) {
    throw new AppError("bad_request", "缺少改为公开许可，未写入。请在 MCP 服务中另行授权，或省略 private 保持原标记。");
  }
}

function authorization(scope:McpScope) {
  return {
    verify:scope.verify,
    async ensure(root:string,key:string,directory:boolean) {
      await ensure(root,scope,key,directory);
    },
  };
}

type NewDocContent = Parameters<ArticleWrites["create"]>[3];
type Tree = (refresh?: boolean) => Promise<TreeNode[]>;

type Read = (root: string, path: string) => Promise<Doc>;

export class McpNotes {
  private readonly root: () => Promise<string>;
  private readonly list: Tree;
  private readonly write: ArticleWrites;
  private readonly article: Read;

  constructor(root: () => Promise<string>, list: Tree, write: ArticleWrites, article: Read) {
    this.root = root;
    this.list = list;
    this.write = write;
    this.article = article;
  }

  async tree(scope: McpScope) {
    await scope.verify();
    if (!scope.read.includes("article")) denied();
    if (scope.includePrivate) return this.list();
    return await privateDocRoot(await this.root()) ? [] : visible(await this.list(true));
  }

  async paths(scope: McpScope) {
    if (scope.includePrivate) return;
    return flatten(await this.tree(scope)).flatMap(item => {
      const key = item.type === "article" ? item.path : item.indexPath;
      return key ? [key] : [];
    });
  }

  async read(scope: McpScope, key: string) {
    const vault = await this.root();
    const paths = await ensure(vault, scope, key, false);
    const doc = await this.article(vault, key);
    if (!scope.includePrivate && (doc.props.private || doc.frontMatterError)) denied();
    return paths ? {...doc,body:readableMarkdown(doc.body,doc.path,new Set(paths))} : doc;
  }

  // 全文索引是桌面共用的纯文本，已丢失链接位置。若正文必须裁剪，不能转发旧片段。
  async searchHits(scope:McpScope,query:string,hits:SearchHit[],allowed?:string[]) {
    if (scope.includePrivate || !hits.length) return hits;
    const root = await this.root();
    const paths = new Set(allowed);
    const terms = queryWords(query).flatMap(w=>w.terms);
    const safe:SearchHit[] = [];
    for (const hit of hits) {
      const doc = await this.article(root,hit.path);
      if (doc.props.private || doc.frontMatterError) continue;
      const body = readableMarkdown(doc.body,doc.path,paths);
      if (body===doc.body) safe.push(hit);
      else if (terms.every(term=>(doc.title+"\n"+body).toLowerCase().includes(term))) safe.push({...hit,sections:[]});
    }
    return safe;
  }

  async update(scope: McpScope, key: string, change: { body?: string; patch?: DocPropsPatch }, version: string) {
    writable(scope, change.patch?.private);
    return this.write.update(authorization(scope),key,change,version);
  }

  async create(scope: McpScope, dir: string, title: string, input: NewDocContent) {
    writable(scope, input.private);
    return this.write.create(authorization(scope),dir,title,input);
  }
}

export function createMcpNotes(root: () => Promise<string>, tree: Tree, write: ArticleWrites, read: Read) {
  return new McpNotes(root, tree, write, read);
}
