import { promises as fs } from "node:fs";
import { z } from "zod";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";
import { sha256Hex } from "../util/hash.ts";
import { conflict, type WorkspaceFiles } from "./workspace.ts";
import { recoverRevision } from "./revision.ts";

export interface Addition {
  key: string;
  data: string | Buffer;
}

const proof = z.object({ key: z.string(), digest: z.string().length(64) }).strict();
const transaction = z.object({
  sourceId: z.uuid(), id: z.uuid(), planned: z.array(proof).min(1), retire: z.array(proof),
  created: z.number().int().nonnegative(),
}).strict();

type Receipt = z.infer<typeof transaction>;
type Proof = z.infer<typeof proof>;

function evidence(item: Addition): Proof {
  return { key: item.key, digest: sha256Hex(item.data) };
}

async function matches(files: WorkspaceFiles, item: Proof): Promise<boolean> {
  const bytes = await files.bytes(item.key);
  if (!bytes) return false;
  if (sha256Hex(bytes) !== item.digest) conflict(`归档中断后内容已变化，请核对 ${item.key}`);
  return true;
}

async function checkRetired(files: WorkspaceFiles, receipt: Receipt, committed: boolean) {
  for (const item of receipt.retire) {
    if (!item.key.startsWith(`inbox/${receipt.id}/`)) conflict("待办附件归属不明");
    if (!(await matches(files, item)) && !committed) conflict("归档中断且原件不完整，请核对待办");
  }
}

async function finish(files: WorkspaceFiles, journal: string, receipt: Receipt): Promise<void> {
  const present = [];
  for (const [index, item] of receipt.planned.entries()) {
    if (!await matches(files, item)) continue;
    if (index >= receipt.created) conflict("无法核实归档目标的归属，请保留原件并核对");
    present.push(item);
  }
  const committed = present.length === receipt.planned.length;
  await checkRetired(files, receipt, committed);
  // 最后一项是唯一归档指向。它已存在但目标缺件时不能把它删掉再建第二份。
  if (!committed && present.includes(receipt.planned[receipt.planned.length - 1])) {
    conflict("归档结果不完整，请核对正式资料和原稿");
  }
  for (const item of committed ? receipt.retire : present.reverse()) {
    await files.remove(item.key, item.digest);
  }
  files.check();
  await fs.unlink(journal);
}

/** IN-02 持有同一仓锁时执行。过渡记录只有相对路径和校验值，存放于本机锁目录。 */
export async function recover(files: WorkspaceFiles, journal: string, sourceId: string): Promise<boolean> {
  const text = await fs.readFile(journal, "utf8").catch((error: unknown) => {
    if (!isErrno(error, "ENOENT")) throw error;
    return undefined;
  });
  if (text === undefined) return false;
  const record: unknown = JSON.parse(text);
  if (record && typeof record === "object" && "kind" in record) {
    await recoverRevision(files, journal, sourceId, record);
    return true;
  }
  const receipt = transaction.parse(record);
  if (sourceId !== receipt.sourceId) conflict("未完成归档的资料源已改变");
  await finish(files, journal, receipt);
  return true;
}

export async function commit(
  files: WorkspaceFiles, journal: string, sourceId: string, id: string, additions: Addition[], retire: Proof[],
): Promise<void> {
  const receipt: Receipt = { sourceId, id, planned: additions.map(evidence), retire, created: 0 };
  for (const { key } of additions) {
    if (await files.bytes(key)) conflict(`归档目标已存在：${key}`);
  }
  await checkRetired(files, receipt, false);
  files.check();
  await writeFileAtomic(journal, JSON.stringify(receipt));
  for (const item of additions) {
    await files.create(item.key, item.data);
    files.check();
    receipt.created++;
    await writeFileAtomic(journal, JSON.stringify(receipt));
  }
  await finish(files, journal, receipt);
}
