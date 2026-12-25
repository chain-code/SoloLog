import { locationKey, storedPath } from "../../vault/locations.ts";
import { randomUUID } from "node:crypto";
import type { ComparedFile, ResourceDetail, VersionEntry } from "../../contract/library.ts";
import type { SkillFile } from "../../contract/workspace.ts";
import { gitQuery, requireGitRepo } from "../../git/git.ts";
import { binaryFile, readBlob, readTree, type GitTree } from "../../git/objects.ts";
import { nativeFile } from "../catalog/packages.ts";
import { capture, paths, reload, type Copy } from "../snapshots.ts";
import { sha256Hex, versionOf } from "../../util/hash.ts";

import { splitFile } from "../../vault/frontMatterEdit.ts";
import { relocatedPath } from "../../vault/identities.ts";
import { conflict, fileInfo, WorkspaceFiles } from "../../vault/workspace.ts";

export function textContent(path: string, data: Buffer) {
  if (binaryFile(path,data) || data.includes(0)) return;
  try {
    return new TextDecoder("utf-8",{ fatal:true }).decode(data);
  } catch { return; }
}

/** 不检出文件，不借用现有工作树中的清单或缺失的附件。 */
class CommitFiles extends WorkspaceFiles {
  private readonly tree: GitTree;
  constructor(files: WorkspaceFiles, tree: GitTree) {
    super(files.root,files.check);
    this.tree = tree;
  }
  override async bytes(key: string) {
    const id = this.tree.get(key);
    return id ? readBlob(this.root,id) : undefined;
  }
  override async names(dir: string) {
    const paths = await this.packageFiles(dir);
    return [...new Set(paths.map(path => path.split("/")[0]))];
  }
  override async packageFiles(dir: string) {
    return [...this.tree.keys()].filter(k => k.startsWith(dir + "/")).map(k => k.slice(dir.length+1));
  }
  override async describe(key: string, path: string, purpose: string) {
    const data = await this.bytes(key);
    if (!data) conflict("历史原件缺失：" + path);
    return fileInfo(path,purpose,data);
  }
}

async function committed(files: WorkspaceFiles, item: ResourceDetail): Promise<VersionEntry[]> {
  try {
    await requireGitRepo(files.root,"资料仓库","vaultPath");
    const names = paths(item);
    if (item.type==="tool" || item.type==="bookmark") {
      const area = item.type==="tool" ? "tools" : "bookmarks";
      names.push(locationKey(area,item.id), await storedPath(files,area,item.id));
    }
    const keys = names.map(key => ":(literal)" + key);
    const output = await gitQuery(files.root).raw(["log","--format=%H%x00%ct%x00%s","--", ...keys]);
    return output.trim().split("\n").filter(Boolean).map(line => {
      const [id, seconds, label] = line.split("\0");
      return { id, label: id.slice(0,8) + " " + label,source:"git", time:Number(seconds)*1000 };
    });
  } catch { return []; }
}

function relocateCopy(copy: Copy, path: string) {
  const data = copy.data.get(paths(copy.item)[0]);
  if (!data) conflict("找不到文章原始版本");
  const id = copy.item.id.startsWith("path:") ? "path:" + path : copy.item.id;
  copy.item = { ...copy.item,id,path };
  copy.data = new Map([[paths(copy.item)[0],data]]);
}

interface Session {
  entry: VersionEntry;
  copy: Copy;
  root: string;
}

function matches(s: Session, root: string, item: ResourceDetail) {
  const saved = s.copy.item;
  if (root !== s.root || saved.type !== item.type) return false;
  return saved.id === item.id || (saved.type === "article" && saved.id.startsWith("path:") && saved.path === item.path);
}

/** 只有会话内部能共享已校验的附件，比较和还原各取独立副本。 */
function toolSnapshot(copy: Copy, share?: (file: SkillFile, bytes: Buffer) => Buffer): Copy {
  if (copy.item.tool?.kind !== "file") return copy;
  const dir = paths(copy.item)[1];
  const attachments = new Map(copy.item.files.filter(file => !nativeFile("tool", file.path))
    .map(file => [dir + "/" + file.path, file]));
  const data = new Map<string, Buffer>();
  for (const [key, bytes] of copy.data) {
    const file = attachments.get(key);
    data.set(key, file && share ? share(file, bytes) : Buffer.from(bytes));
  }
  return { item: structuredClone(copy.item), data };
}

export class History {
  private readonly records: Session[] = [];
  private readonly attachments = new Map<string, Buffer>();

  /** 跟随已经核实的文章或父目录操作。原址重新建文不能看到旧稿。 */
  relocate(root: string, before: string, next?: string) {
    for (let i = this.records.length - 1; i >= 0; i--) {
      const { root: recorded, copy } = this.records[i];
      if (!articleAt(recorded,root,copy.item)) continue;
      const { path } = copy.item;
      if (path !== before && !path.startsWith(before + "/")) continue;
      const moved = relocatedPath(path, before, next);
      if (moved) relocateCopy(copy, moved);
      else this.records.splice(i,1);
    }
  }

  remember(root: string, copy: Copy, sourceId?: string) {
    if (copy.item.damaged) return;
    const time = Date.now();
    const entry: VersionEntry = { id:randomUUID(), label:"修改前 · " + copy.item.title, source:"session", time };
    const snapshot = toolSnapshot(copy, ({ size, digest }, bytes) => {
      const key = `${root}\0${sourceId}\0${size}:${digest}`;
      const existing = this.attachments.get(key);
      if (existing) return existing;
      const saved = Buffer.from(bytes);
      this.attachments.set(key, saved);
      return saved;
    });
    this.records.unshift({ root, entry, copy: snapshot });
  }

  async beforeArticle(root: string, path: string) {
    if (!/\.md$/i.test(path) || path.endsWith("_index.md")) return;
    const key = "docs/" + path;
    const files = new WorkspaceFiles(root,() => {});
    const bytes = await files.bytes(key).catch(() => undefined);
    if (!bytes) return;
    const item: ResourceDetail = { id:"path:" + path, type:"article", path, title:path, folder:"", private:true,
      inherited:false, description:"", version:versionOf(bytes), dependencies:[], missing:[], fileNames:[], files:[] };
    return () => {
      const latest = this.records.find(s => matches(s,root,item));
      if (latest && Date.now()-latest.entry.time < 30000) return;
      this.remember(root,{ item,data:new Map([[key,bytes]]) });
    };
  }

  async list(files: WorkspaceFiles, item: ResourceDetail) {
    const entries = this.records.filter(record => matches(record,files.root,item)).map(record => record.entry);
    return [...entries,...await committed(files,item)];
  }

  async selected(files: WorkspaceFiles, item: ResourceDetail, entry: string): Promise<Copy> {
    const session = this.records.find(s => s.entry.id === entry && matches(s,files.root,item));
    if (session) return toolSnapshot(session.copy);
    if (!(await committed(files,item)).some(v => v.id === entry)) conflict("所选版本已失效");
    const git = new CommitFiles(files,await readTree(files.root,entry));
    return capture(git,item.type === "article" ? item : await reload(git,{ ...item,damaged:undefined }));
  }
}

function properties(name: string, data: Buffer | undefined, article: boolean) {
  if (!data) return;
  const bytes = article ? Buffer.from(splitFile(data.toString("utf8")).body) : data;
  return { digest:sha256Hex(bytes),size:bytes.length,text:textContent(name,bytes) };
}

function articleAt(recorded: string,root: string,item: ResourceDetail) {
  return recorded === root && item.type === "article";
}

export function comparison(before: Copy, after: Copy): ComparedFile[] {
  const article = before.item.type === "article";
  const [metadata,dir] = paths(before.item);
  const keys = new Set([...before.data.keys(), ...after.data.keys()]);
  const files: ComparedFile[] = [];
  for (const key of keys) {
    if (dir && key === metadata) continue;
    files.push({ path:dir ? key.slice(dir.length+1) : key,
      before:properties(key,before.data.get(key),article), after:properties(key,after.data.get(key),article) });
  }
  return files;
}

