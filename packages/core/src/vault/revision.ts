import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { z } from "zod";
import { writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { conflict, type WorkspaceFiles } from "./workspace.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/).nullable();
const plan = z.object({
  kind: z.literal("revision"), sourceId: z.uuid(), operation: z.uuid(),
  edits: z.array(z.object({ key: z.string(), before: hash, after: hash }).strict()),
}).strict();
type Plan = z.infer<typeof plan>;
type Edit = Plan["edits"][number];
export type Originals = Map<string,Buffer>;
const digest = (data?: Buffer) => data ? sha256Hex(data) : null;
const backup = (journal: string, p: Plan, edit: Edit) => `${journal}.${p.operation}.${p.edits.indexOf(edit)}.bak`;

async function apply(files: WorkspaceFiles, key: string, previous: string | null, data?: Buffer) {
  if (digest(await files.bytes(key)) !== previous) conflict(`变更冲突，请核对 ${key}`);
  if (previous === null && data) await files.create(key,data);
  else if (data) await files.write(key,data);
  else if (previous) await files.remove(key,previous);
}

async function cleanup(files: WorkspaceFiles, journal: string, p: Plan) {
  files.check();
  await fs.unlink(journal);
  for (const e of p.edits) {
    if (e.before) await fs.unlink(backup(journal,p,e));
  }
}

async function original(journal: string, p: Plan, e: Edit) {
  if (!e.before) return;
  const data = await fs.readFile(backup(journal,p,e));
  if (digest(data) !== e.before) conflict(`恢复副本不匹配：${e.key}`);
  return data;
}

/** 所有文件已落地才承认完成。中间状态只回退本次改过且字节可核验的文件。 */
export async function recoverRevision(files: WorkspaceFiles, journal: string, sourceId: string, record: unknown) {
  const p = plan.parse(record);
  if (sourceId !== p.sourceId) conflict("中断的修改不属于当前资料源");
  const changed = [];
  for (const e of p.edits) {
    const current = digest(await files.bytes(e.key));
    if (current === e.after) changed.push(e);
    else if (current !== e.before) conflict(`修改中断后文件已变化，请先核对 ${e.key}`);
  }
  const done = changed.length === p.edits.length;
  if (!done) {
    for (const e of changed.reverse()) await apply(files,e.key,e.after,await original(journal,p,e));
  }
  await cleanup(files,journal,p);
  return done;
}

function edits(before: Originals, after: Originals) {
  const keys = new Set([...before.keys(), ...after.keys()]);
  return [...keys].map(key => ({ key, before: digest(before.get(key)), after: digest(after.get(key)) }))
    .filter(item => item.before !== item.after);
}

export async function revise(files: WorkspaceFiles, journal: string, sourceId: string, before: Originals, after: Originals) {
  const p: Plan = { kind: "revision", operation: randomUUID(), sourceId, edits: edits(before,after) };
  if (!p.edits.length) return [];
  for (const e of p.edits) {
    const bytes = before.get(e.key);
    files.check();
    if (bytes) await fs.writeFile(backup(journal,p,e), bytes, { flag: "wx", mode: 0o600 });
  }
  files.check();
  await writeFileAtomic(journal,JSON.stringify(p));
  try {
    for (const e of p.edits) await apply(files, e.key, e.before, after.get(e.key));
  } finally {
    files.check();
    if (!await recoverRevision(files,journal,sourceId,p)) conflict("原件未能全部写入，已回退");
  }
  return p.edits;
}
