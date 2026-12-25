import { alignLocations, bookmarkIds, storedPath } from "../../vault/locations.ts";
import { randomUUID } from "node:crypto";
import path from "node:path";
import pLimit from "p-limit";
import { z } from "zod";
import { AppError, isRequestTimeout } from "../../contract/errors.ts";
import type { CommandArgs } from "../../contract/commands.ts";
import type { BookmarkCandidate, ResourceDetail } from "../../contract/library.ts";
import { bookmarkSchema, repositoryName, validWebAddress, type Bookmark } from "../../contract/resources.ts";
import { folded } from "../catalog/packages.ts";
import { buildTree } from "../../vault/tree.ts";
import type { TreeNode } from "../../contract/vault.ts";
import { destination } from "../catalog/records.ts";
import { sha256Hex } from "../../util/hash.ts";
import { revise } from "../../vault/revision.ts";
import { readDoc } from "../../vault/docs.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";

const stored = z.object({ folder:z.string(), private:z.boolean(), bookmark:bookmarkSchema, added:z.number().optional() }).strict();
const remote = z.object({
  id: z.number().int().positive(), full_name: z.string(), private: z.literal(false), description: z.string().nullish(),
  stargazers_count: z.number(), forks_count: z.number(), language: z.string().nullish(), pushed_at: z.string().nullish(),
  license: z.object({ spdx_id: z.string().nullish() }).nullish(),
});
export const bookmarkKey = (id: string) => `bookmarks/${z.uuid().parse(id)}.json`;
const home = (name: string) => "https://github.com/" + name;

function slug(url: string) {
  const name = repositoryName(url);
  if (!name) invalid("请输入 GitHub 公开仓库首页地址", "url");
  return name;
}

export function readingLink(url: string) {
  if (!validWebAddress(url)) invalid("请填写不含凭据的 HTTP(S) 网址", "url");
  const target = new URL(url);
  return { kind:"link" as const, url:target.href, name:target.host };
}

export function unsyncedCard(url:string, description:string, repository?:string): Bookmark {
  const address = repository ? {name:repository,url:home(repository)} : readingLink(url);
  return { ...address, description,repoId:null,stars:0,forks:0,license:"",language:"",pushedAt:"",fetchedAt:"",note:"" };
}

export function newBookmark({url,note="",title,description=""}:CommandArgs<"library.bookmark">) {
  const target = readingLink(url);
  const card = unsyncedCard(url,description,target.name === "github.com" ? slug(url) : undefined);
  return bookmarkSchema.parse({ ...card, note, title });
}

export function identity(card: Bookmark) {
  return card.kind === "link" ? new URL(card.url).href : folded(card.name);
}

function validIdentity(card: Bookmark) {
  if (card.kind !== "link") return slug(card.url) === card.name;
  return card.repoId === null && readingLink(card.url).name === card.name;
}

function displayName(card:Bookmark) {
  return card.title || card.name;
}

const githubTimeout = "连接 GitHub 超时，请稍后重试";

export function githubQuery(endpoint?: string) {
  const base = endpoint && /^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint) ? endpoint : "https://api.github.com";
  return async (name: string): Promise<unknown> => {
    const result = await fetch(`${base}/repos/${name}`, { signal: AbortSignal.timeout(15000), redirect: "error" });
    if (isRequestTimeout(result.status)) invalid(githubTimeout);
    if ([403,429].includes(result.status)) invalid("GitHub 访问受限，请稍后重试");
    if (!result.ok) invalid("仓库不可见或请求失败，请核对链接");
    return result.json();
  };
}

type Query = ReturnType<typeof githubQuery>;

export async function snapshot(query: Query, url: string, note = ""): Promise<Bookmark> {
  const name = slug(url);
  const result = await query(name).catch((error: unknown) => {
    if (error instanceof AppError) throw error;
    if (isRequestTimeout(error)) invalid(githubTimeout);
    return invalid("无法连接 GitHub，未改动已有快照，请稍后重试");
  });
  const parsed = remote.safeParse(result);
  if (!parsed.success) invalid("无法核实公开仓库，请核对原链接");
  const repo = parsed.data;
  if (slug(home(repo.full_name)).toLowerCase() !== name.toLowerCase()) invalid("返回的仓库身份不匹配");
  return toBookmark(repo, note);
}

/** 仅在同一实例的生成与提交之间保留一份已核实的快照。刷新不传绑定，始终重新核对。 */
export function repositoryCards(injected?: Query, endpoint?: string) {
  const query = injected || githubQuery(endpoint);
  let pending: {binding:string; card:Bookmark} | undefined;
  function take(saved: Bookmark, binding?: string) {
    const previous = pending;
    pending = undefined;
    if (!previous || previous.binding !== binding) return;
    const card = previous.card;
    if (identity(card) !== identity(saved) || card.description !== saved.description) return;
    if (Date.now() - Date.parse(card.fetchedAt) < 120000) return card;
  }
  return {
    read(url:string) {
      pending = undefined;
      return snapshot(query,url);
    },
    remember(binding:string, card:Bookmark, description:string) {
      pending = { binding, card:{...card,description} };
    },
    async refresh(saved:Bookmark, binding?:string) {
      if (saved.kind === "link") invalid("请选择 GitHub 仓库");
      const next = take(saved,binding) || await snapshot(query,saved.url);
      return { ...next,description:saved.description,title:saved.title,note:saved.note };
    },
  };
}

function toBookmark(repo: z.infer<typeof remote>, note: string) {
  return bookmarkSchema.parse({
    repoId: repo.id, name: repo.full_name, url: home(repo.full_name), description: repo.description ?? "",
    stars: repo.stargazers_count, forks: repo.forks_count, license: repo.license?.spdx_id ?? "",
    language: repo.language ?? "", pushedAt: repo.pushed_at ?? "", fetchedAt: new Date().toISOString(), note,
  });
}

export async function readBookmark(files: WorkspaceFiles, id: string): Promise<ResourceDetail & { bookmark: Bookmark }> {
  const item = await files.json(await storedPath(files,"bookmarks",id),stored);
  if (!item || !validIdentity(item.bookmark)) conflict("收藏已失效，请核对");
  const { folder, bookmark } = item;
  const { hash, inherited } = await destination(files,{ type: "bookmark",folder });
  return { id, type: "bookmark", title: displayName(bookmark), description: bookmark.description, path: bookmark.name, ...item,
    version: sha256Hex(JSON.stringify([item,hash])), inherited, dependencies: [], files: [], fileNames: [], missing: [] };
}

export async function bookmarks(files: WorkspaceFiles) {
  const items = [];
  const seen = new Set<number | string>();
  for (const id of await bookmarkIds(files)) {
    const item = await readBookmark(files,id);
    const repo = item.bookmark.repoId;
    const name = identity(item.bookmark);
    if (seen.has(name) || (repo && seen.has(repo))) conflict("存在重复的收藏身份，请核对");
    seen.add(name);
    if (repo) seen.add(repo);
    items.push(item);
  }
  return items;
}

type Cards = Awaited<ReturnType<typeof bookmarks>>;

export function checkTitle(cards: Cards, bookmark: Bookmark, folder:string) {
  const title = folded(displayName(bookmark));
  if (cards.some(row => folded(row.folder)===folded(folder) && folded(row.title)===title)) {
    invalid("同一目录已有同名收藏，请修改名称或目标目录", "title");
  }
}

export function duplicateOf(cards: Cards, bookmark: Bookmark) {
  const key = identity(bookmark);
  return cards.find(item => identity(item.bookmark) === key ||
    (bookmark.repoId !== null && item.bookmark.repoId === bookmark.repoId));
}

export async function collect(files: WorkspaceFiles, journal:string, sourceId:string, bookmark: Bookmark, folder?: string, own = true) {
  const cards = await bookmarks(files);
  const duplicate = duplicateOf(cards,bookmark);
  if (duplicate) return { ...duplicate, duplicate: true };
  const id = randomUUID();
  const category = folder ?? (bookmark.language.replace(/[<>:"/\\|?*]/g,"").trim() || "其他");
  checkTitle(cards,bookmark,category);
  await destination(files, { type: "bookmark", folder: category });
  const after = new Map([[bookmarkKey(id),Buffer.from(JSON.stringify({ folder: category, private: own, bookmark, added:Date.now() }))]]);
  const before = new Map<string,Buffer>();
  await alignLocations(files,before,after);
  await revise(files,journal,sourceId,before,after);
  return { ...await readBookmark(files,id), duplicate: false };
}

function extract(body: string, initial: string, allowMissing: boolean) {
  const rows: BookmarkCandidate[] = [];
  let folder = initial;
  for (const line of body.split("\n")) {
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    if (heading) folder = heading[1].trim();
    const matches = line.matchAll(/(?:\[([^\]]+)\]\()?https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?(?=[\s)>，。]|$)/gi);
    for (const match of matches) {
      const name = slug(match[0].slice(match[0].toLowerCase().indexOf("https:")));
      rows.push({ label: match[1] || name, url: home(name), folder });
    }
    if (allowMissing && /^\s*[-*+]\s+/.test(line) && !/https?:/.test(line)) rows.push({ label: line.replace(/^\s*[-*+]\s+/,""),url:"",folder });
  }
  return rows;
}
function documents(nodes: TreeNode[]): string[] {
  return nodes.flatMap(item => item.type === "article" && item.path ? [item.path] : documents(item.children ?? []));
}

async function candidates(files: WorkspaceFiles, name: string) {
  const doc = await readDoc(files.root,relativeName(name));
  if (doc.kind !== "article") invalid("请选择旧收藏文章");
  const legacy = /收藏|开源项目|书签/.test(doc.title);
  if (!legacy && !/https:\/\/github\.com\//i.test(doc.body)) return [];
  const dir = path.posix.dirname(name);
  return extract(doc.body,dir === "." ? "" : dir,legacy);
}

export async function importCandidates(files: WorkspaceFiles) {
  const tree = await buildTree(path.join(files.root,"docs"));
  const limit = pLimit(16);
  const results = await Promise.all(documents(tree).map(name => limit(() => candidates(files,name))));
  return results.flat();
}
