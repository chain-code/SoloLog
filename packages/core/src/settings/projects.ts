import pLimit from "p-limit";
import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError } from "../contract/errors.ts";
import { projectName, type LocalProject } from "../contract/projects.ts";
import type { Settings } from "../contract/settings.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";

const registry = z.array(z.object({
  id: z.uuid(), name: projectName, root: z.string().refine(path.isAbsolute), identity: z.string(),
  grants: z.array(z.string().length(64)),
}).strict());
export type Registered = z.infer<typeof registry>[number];
type Root = Pick<Registered, "root" | "identity">;
const folded = (name: string) => name.normalize("NFC").toLowerCase();
const contains = (a: string, b: string) => !path.relative(a, b).split(path.sep).includes("..") && !path.isAbsolute(path.relative(a,b));
const overlaps = (a: string, b: string) => contains(a,b) || contains(b,a);
const expired = () => new AppError("conflict", "项目目录已变化，请重新核对");

async function inspect(directory: string): Promise<Root> {
  const info = await lstat(directory, { bigint: true }).catch(() => null);
  if (!info?.isDirectory() || !path.isAbsolute(directory) || path.parse(directory).root === directory) {
    throw new AppError("bad_request", "项目目录不可用，请选择本机已有的独立目录");
  }
  return { root: await realpath(directory), identity: `${info.dev}:${info.ino}:${info.birthtimeNs}` };
}

async function verifyDirectory(source: Root, dataDir: string, settings: () => Settings, vault: () => Promise<string>) {
  const actual = await inspect(source.root);
  if (source.identity !== actual.identity || source.root !== actual.root) throw expired();
  const config = settings();
  for (const directory of [dataDir, await vault(), config.hugoProjectPath, config.deployRepoPath].filter(Boolean)) {
    if (overlaps(actual.root, await realpath(directory).catch(() => directory))) {
      throw new AppError("conflict", "项目目录与资料库、应用数据或站点目录重叠");
    }
  }
}

async function readRegistry(file: string): Promise<Registered[]> {
  try {
    return registry.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (isErrno(error,"ENOENT")) return [];
    throw new AppError("conflict", "本机项目登记损坏，请先核对项目设置");
  }
}

function currentRecord(rows: Registered[], project: Registered) {
  const row = rows.find(r => r.id === project.id);
  if (!row || row.root !== project.root || row.name !== project.name || row.identity !== project.identity) throw expired();
  return row;
}

export function projectRegistry(dataDir: string, settings: () => Settings, vault: () => Promise<string>) {
  const file = path.join(dataDir, "projects.json");
  const serialize = pLimit(1);
  let selected: (Root & { ticket: string }) | undefined;

  const list = () => readRegistry(file);

  function update<T>(action: (rows: Registered[]) => Promise<T>) {
    return serialize(async () => {
      const rows = await list();
      const result = await action(rows);
      await writeFileAtomic(file, JSON.stringify(rows));
      return result;
    });
  }

  const verify = (source: Root) => verifyDirectory(source, dataDir, settings, vault);

  async function select(directory: string) {
    const source = await inspect(directory);
    await verify(source);
    selected = { ...source, ticket: randomUUID() };
    return { ticket: selected.ticket, name: path.basename(source.root), path: source.root };
  }

  async function bind({ticket, name}: {ticket: string; name: string}): Promise<LocalProject> {
    const choice = selected;
    if (ticket !== choice?.ticket) throw expired();
    return update(async rows => {
      if (selected !== choice) throw expired();
      await verify(choice);
      if (rows.some(row => folded(row.name) === folded(name))) throw new AppError("conflict", "已存在同名项目，请换一个名称");
      if (rows.some(row => overlaps(choice.root, row.root))) throw new AppError("conflict", "这个目录或其上下级已接入本机项目");
      const project = { id: randomUUID(), name: projectName.parse(name) };
      rows.push({ ...project, root: choice.root, identity: choice.identity, grants: [] });
      selected = undefined;
      return project;
    });
  }

  function approve(scopes: Map<Registered, string[]>) {
    return update(async rows => {
      for (const [project, grants] of scopes) {
        const row = currentRecord(rows, project);
        row.grants = [...new Set([...row.grants,...grants])];
      }
    });
  }

  async function registered(projects: Registered[]) {
    const rows = await list();
    return projects.map(project => currentRecord(rows, project));
  }

  async function project(id: string) {
    const row = (await list()).find(item => item.id === id);
    if (!row) throw expired();
    await verify(row);
    return row;
  }

  function unbind(id: string) {
    return update(async rows => {
      const index = rows.findIndex(row => row.id === id);
      if (index < 0) throw expired();
      rows.splice(index,1);
    });
  }

  return { list, select, bind, verify, approve, registered, project, unbind };
}
