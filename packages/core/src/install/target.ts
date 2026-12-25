import { lstat, mkdir, open, readdir, realpath, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { BigIntStats } from "node:fs";
import type { Installed } from "../contract/install.ts";
import { sha256Hex } from "../util/hash.ts";
import { conflict, relativeName } from "../vault/workspace.ts";

export interface Part { path: string; bytes: Buffer }
export interface Receipt { path: string; size: number; digest: string }
type Parents = Map<string,string>;
const folded = (s: string) => s.normalize("NFC").toLowerCase();
const identity = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const changed = (): never => conflict("安装目录已变化或有链接，请重新核对");

export function targetPath(key: string): boolean {
  if (/^(?:\.codex\/agents\/[a-z0-9][a-z0-9-]*\.toml|\.claude\/agents\/[a-z0-9][a-z0-9-]*\.md)$/.test(key)) return true;
  if (!/^\.(agents|claude)\/skills\/[a-z0-9][a-z0-9-]*\//.test(key)) return false;
  try {
    relativeName(key.split("/").slice(1).join("/"));
    return true;
  } catch {
    return false;
  }
}

function layout(paths: string[]) {
  const files = new Set<string>();
  const dirs = new Map<string,string>();
  for (const key of paths) {
    if (!targetPath(key) || files.has(folded(key))) conflict("安装目标越界或文件重名");
    files.add(folded(key));
    for (const { index } of key.matchAll(/\//g)) {
      const parent = key.slice(0,index);
      const prior = dirs.get(folded(parent));
      if (prior && prior !== parent) conflict("包内目录大小写冲突");
      dirs.set(folded(parent),parent);
    }
  }
  for (const key of dirs.keys()) if (files.has(key)) conflict("包内文件与目录重名");
  return [...dirs.values()];
}

async function child(parent: string, name: string) {
  const names = (await readdir(parent)).filter(item => folded(item) === folded(name));
  if (!names.length) return;
  if (names.length !== 1 || names[0] !== name) conflict("安装目标与现有项大小写或拼写冲突");
  return inspect(path.join(parent,name));
}

async function inspect(file: string) {
  const stat = await lstat(file,{bigint:true});
  if (stat.isSymbolicLink()) changed();
  if (await realpath(file) !== file) changed();
  return stat;
}

async function directory(root: string, key: string) {
  const stat = key ? await child(path.dirname(path.join(root,key)),path.basename(key)) : await inspect(root);
  if (!stat) return;
  if (!stat.isDirectory()) changed();
  return identity(stat);
}

// 只有已核实同一安装记录的缺失文件才允许补入已有目录。
export async function inspectTarget(root: string, paths: string[], repair:readonly string[]=[]) {
  const dirs = layout(paths);
  const existing: Parents = new Map([[".",(await directory(root,""))!]]);
  for (const key of dirs) {
    if (!existing.has(path.posix.dirname(key))) continue;
    const id = await directory(root,key);
    if (!id) continue;
    if (key.split("/").length > 2 && !repair.some(file=>file.startsWith(key+"/"))) conflict("已存在同名技能目录，不能覆盖");
    existing.set(key,id);
  }
  for (const file of paths) {
    const dir = path.posix.dirname(file);
    if (existing.has(dir) && await child(path.join(root,dir),path.basename(file))) conflict("已存在同名文件，不能覆盖");
  }
  return { dirs, existing, paths, repair };
}

async function parentsMatch(root: string, key: string, expected: Parents) {
  let current = ".";
  for (const name of [".",...path.posix.dirname(key).split("/")]) {
    current = path.posix.join(current,name);
    const id = await directory(root,current === "." ? "" : current);
    if (expected.get(current) !== id) changed();
  }
}

async function locate(root: string, key: string) {
  if (!targetPath(key)) changed();
  const names = key.split("/");
  let dir = root;
  for (const name of names.slice(0,-1)) {
    const stat = await child(dir,name);
    if (!stat) return;
    if (!stat.isDirectory()) changed();
    dir = path.join(dir,name);
  }
  return child(dir,names.at(-1)!);
}

async function readTarget(root: string, record: Receipt, expectedId?: string) {
  const info = await locate(root,record.path);
  if (!info) return "missing";
  if (!info.isFile() || info.nlink !== 1n) changed();
  if (expectedId && expectedId !== identity(info)) changed();
  if (info.size !== BigInt(record.size)) return "modified";
  const handle = await open(path.join(root,record.path),"r");
  try {
    if (identity(await handle.stat({bigint:true})) !== identity(info)) changed();
    return sha256Hex(await handle.readFile()) === record.digest ? "installed" : "modified";
  } finally {
    await handle.close();
  }
}

export async function statusOf(root: string, items: Receipt[]): Promise<Installed["files"]> {
  try {
    if (!items.length) return "local";
    await directory(root,"");
    for (const item of items) {
      const status = await readTarget(root,item);
      if (status !== "installed") return status;
    }
    return "installed";
  } catch {
    return "unknown";
  }
}

export const receipt = (item: Part): Receipt => ({path:item.path,size:item.bytes.length,digest:sha256Hex(item.bytes)});

async function addFile(root: string, item: Part, expected: Parents, added: Parents, check: () => void) {
  const file = path.join(root,item.path);
  const dir = path.dirname(file);
  check();
  if (await child(dir,path.basename(file))) changed();
  await parentsMatch(root,item.path,expected);
  const handle = await open(file,"wx",0o600);
  try {
    const id = identity(await handle.stat({bigint:true}));
    added.set(item.path,id);
    await parentsMatch(root,item.path,expected);
    if (identity(await inspect(file)) !== id) changed();
    await handle.writeFile(item.bytes);
  } finally {
    await handle.close();
  }
}

async function rollback(root: string, parts: Part[], expected: Parents, added: Parents) {
  const items = new Map(parts.map(item => [item.path,item]));
  for (const [key,id] of [...added].reverse()) {
    try {
      await parentsMatch(root,key,expected);
      const target = path.join(root,key);
      const part = items.get(key);
      if (!part) {
        if (await directory(root,key) === id) await rmdir(target);
      } else if (await readTarget(root,receipt(part),id) === "installed") {
        await unlink(target);
      }
    } catch {
      // 身份不明、外部改动或非空目录一律保留。
    }
  }
}

async function addDirectory(root: string, dir: string, expected: Parents, added: Parents) {
  await parentsMatch(root,dir,expected);
  await mkdir(path.join(root,dir));
  const id = await directory(root,dir);
  if (!id) return changed();
  added.set(dir,id);
  expected.set(dir,id);
}

export async function writeTargets(root: string, parts: Part[], plan: Awaited<ReturnType<typeof inspectTarget>>, check: () => void) {
  const current = await inspectTarget(root,parts.map(item=>item.path),plan.repair);
  if (JSON.stringify([current.paths,...current.existing]) !== JSON.stringify([plan.paths,...plan.existing])) changed();
  const expected = current.existing;
  const added: Parents = new Map();
  try {
    for (const dir of current.dirs) {
      if (expected.has(dir)) continue;
      check();
      await addDirectory(root,dir,expected,added);
    }
    for (const part of parts) await addFile(root,part,expected,added,check);
    check();
    for (const part of parts) {
      await parentsMatch(root,part.path,expected);
      if (await readTarget(root,receipt(part),added.get(part.path)) !== "installed") changed();
    }
    check();
  } catch (error) {
    await rollback(root,parts,expected,added);
    throw error;
  }
}
