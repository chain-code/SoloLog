import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { invalid, conflict } from "../contract/errors.ts";
import type { SaveReceipt } from "../contract/vault.ts";
import type { SkillFile } from "../contract/workspace.ts";
import { isErrno, isTempFile, tempFileFor, writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { normalizeRelPath } from "./paths.ts";
import { reservedNames } from "./format.ts";

export const fileRecord = z.object({
  path: z.string(), purpose: z.string(), size: z.number().int().nonnegative(), digest: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

export { invalid, conflict } from "../contract/errors.ts";

/** 只接受原样的跨平台相对路径。仓库中的 JSON 和浏览器输入均不可信。 */
export function relativeName(name: string): string {
  const parts = normalizeRelPath(name).split("/");
  if (parts.join("/") !== name || parts.some(part => /[ .]$|[<>"|?*]|^\.|^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part))) {
    invalid(`无效的相对路径：${name}`);
  }
  return name;
}

async function inspect(file: string) {
  const stat = await fs.lstat(file).catch((error: unknown) => {
    if (isErrno(error, "ENOENT")) return null;
    throw error;
  });
  if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink > 1)) invalid("不能使用链接，请核对文件归属");
  return stat;
}

function segments(key: string): string[] {
  const [area, ...parts] = key.split("/");
  if (key !== "_index.md" && area !== "docs" && !reservedNames.includes(area)) invalid("资料范围无效");
  if (area === "docs" && [".keep",".gitkeep"].includes(parts.at(-1) ?? "")) {
    if (parts.length > 1) relativeName(parts.slice(0,-1).join("/"));
  } else if (parts.length) relativeName(parts.join("/"));
  return [area, ...parts];
}

export function fileInfo(name: string, purpose: string, bytes: Buffer): SkillFile {
  return { path: name, purpose, size: bytes.length, digest: sha256Hex(bytes) };
}

function docFile(dir: string, name: string) {
  if (dir !== "docs" && !dir.startsWith("docs/")) return;
  if (isTempFile(name)) return "skip";
  if ([".keep",".gitkeep"].includes(name)) return "keep";
}

export class WorkspaceFiles {
  onChange?: (key: string) => void;
  onSaved?: (receipt: Omit<SaveReceipt,"binding">, edits: {key:string; after:string|null}[]) => void;
  readonly root: string;
  readonly check: () => void;

  constructor(root: string, check: () => void) {
    this.root = root;
    this.check = check;
  }

  /** 业务模块提供受管相对地址，逐层拒绝符号链接、联接和越界。 */
  async locate(key: string, prepare = false): Promise<string> {
    let current = this.root;
    for (const segment of segments(key)) {
      current = path.join(current, segment);
      const stat = await inspect(current);
      if (prepare && !stat && current !== path.join(this.root, key)) {
        this.check();
        await fs.mkdir(current);
      }
    }
    return current;
  }

  async bytes(key: string): Promise<Buffer | undefined> {
    const file = await this.locate(key);
    return fs.readFile(file).catch((error: unknown) => {
      if (isErrno(error, "ENOENT")) return undefined;
      throw error;
    });
  }

  async json<T>(key: string, schema: z.ZodType<T>): Promise<T | undefined> {
    const value = await this.bytes(key);
    if (!value) return undefined;
    try {
      return schema.parse(JSON.parse(value.toString("utf8")));
    } catch {
      return conflict(`无法解析 ${key}，请核对文件及合并冲突`);
    }
  }

  async names(dir: string): Promise<string[]> {
    const folder = await this.locate(dir);
    return fs.readdir(folder).catch((error: unknown) => {
      if (isErrno(error, "ENOENT")) return [];
      throw error;
    });
  }

  async ids(folder: string, extension = ""): Promise<string[]> {
    const names = await this.names(folder);
    const ids = names.filter(name => name.endsWith(extension) && !name.startsWith("."))
      .map(name => name.slice(0, name.length - extension.length));
    if (ids.some(id => !z.uuid().safeParse(id).success)) conflict(`${folder} 含有未识别的资料，已停止接管`);
    return ids.sort();
  }

  async packageFiles(dir: string, prefix = ""): Promise<string[]> {
    const base = await this.locate(dir);
    const paths: string[] = [];
    for (const entry of await fs.readdir(base, { withFileTypes: true })) {
      const action = entry.isFile() && docFile(dir,entry.name);
      if (action === "skip") continue;
      const name = action === "keep" ? prefix + entry.name : relativeName(prefix + entry.name);
      if (entry.isDirectory()) paths.push(...await this.packageFiles(dir + "/" + entry.name, name + "/"));
      else if (entry.isFile()) paths.push(name);
      else invalid("包内混入链接或未知文件，请核对");
    }
    return paths;
  }

  async describe(key: string, name: string, purpose: string): Promise<SkillFile> {
    const digest = createHash("sha256");
    let size = 0;
    for await (const chunk of createReadStream(await this.locate(key))) {
      const data = chunk as Buffer;
      digest.update(data);
      size += data.length;
    }
    return { path: name, purpose, size, digest: digest.digest("hex") };
  }

  async verified(key: string, item: SkillFile): Promise<Buffer> {
    const bytes = await this.bytes(key);
    if (!bytes || sha256Hex(bytes) !== item.digest || bytes.length !== item.size) {
      conflict(`附件缺失或内容已变化：${item.path}`);
    }
    return bytes;
  }

  async replace(key: string, data: unknown): Promise<void> {
    await this.write(key, JSON.stringify(data) + "\n");
  }

  async write(key: string, data: Buffer | string): Promise<void> {
    const file = await this.locate(key, true);
    this.check();
    await writeFileAtomic(file, data);
    this.onChange?.(key);
  }

  /** 在同一文件系统备齐再排他创建。已有文件不替换，连大小写不同的重名也拒绝。 */
  async create(key: string, data: string | Buffer): Promise<void> {
    const file = await this.locate(key, true);
    const temp = tempFileFor(file);
    this.check();
    await fs.writeFile(temp, data, { flag: "wx" });
    try {
      this.check();
      await fs.link(temp, file);
      this.onChange?.(key);
    } catch (error) {
      if (isErrno(error, "EEXIST")) conflict(`目标已存在：${key}`);
      throw error;
    } finally {
      await fs.unlink(temp);
    }
  }

  async remove(key: string, digest: string): Promise<void> {
    const bytes = await this.bytes(key);
    if (!bytes) return;
    if (sha256Hex(bytes) !== digest) conflict(`内容已变化，已保留：${key}`);
    const file = await this.locate(key);
    this.check();
    await fs.unlink(file);
    this.onChange?.(key);
    const boundary = path.join(this.root, key.split("/")[0]);
    let parent = path.dirname(file);
    while (parent !== boundary) {
      this.check();
      const empty = await fs.rmdir(parent).then(() => true, () => false);
      if (!empty) break;
      parent = path.dirname(parent);
    }
  }
}
