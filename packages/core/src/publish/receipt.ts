import { lstat, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { stop } from "../git/objects.ts";
import { isErrno, writeFileAtomic } from "../util/fsx.ts";

const receipt = z.object({
  version: z.literal(1),
  plan: z.string().min(1),
  target: z.string(),
  base: z.string(),
  digest: z.string(),
  step: z.enum(["transfer", "staged", "committed", "verified"]),
  commit: z.string(),
}).strict();

export type Receipt = z.infer<typeof receipt>;

export async function readReceipt(file: string): Promise<Receipt | null> {
  try {
    if (!(await lstat(path.dirname(file))).isDirectory()) stop("部署回执目录不能是链接");
    if (!(await lstat(file)).isFile()) stop("部署回执必须是普通文件");
    return receipt.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (isErrno(error, "ENOENT")) return null;
    stop("部署回执无法读取，请先核对本机部署记录、工作树和远端");
  }
}

export async function record(file: string, previous: Receipt | null, next: Receipt) {
  const current = await readReceipt(file);
  if (JSON.stringify(current) !== JSON.stringify(previous)) stop("部署回执已变化，请重新核对");
  await writeFileAtomic(file, JSON.stringify(next));
  return next;
}

export async function clearReceipt(file: string, plan: string) {
  const current = await readReceipt(file);
  if (current?.plan === plan && current.step === "verified") await unlink(file);
}

function knownCommit(previous: Receipt, head: string) {
  if (previous.commit) return previous.commit === head;
  // git commit 完成后、下一次回执落盘前也可能退出，调用方还须核实唯一父提交和对象树。
  return previous.step === "staged";
}

function reconcileCommit(previous: Receipt, head: string, tip: string, digest: string) {
  if (!head || !knownCommit(previous, head) || digest !== previous.digest) stop("部署回执与本地提交不符，请核对实际产物");
  if (tip === head) return "已推送，核实后补记本机基线";
  if (tip === previous.base && previous.step !== "verified") return "有待推部署提交，重新核验后可补推";
  stop("部署远端与回执不一致，请先核实，未重复推送");
}

export function reconcile(previous: Receipt | null, target: string, head: string, tip: string, digest: string) {
  if (!previous) {
    if (head !== tip) stop("部署提交与远端不一致，存在未经核准的待推或远端变更，请先核实");
    return;
  }
  if (previous.target !== target) stop("部署回执与目标不符，请先核对上次部署");
  if (head === previous.base && !previous.commit && tip === head) {
    if (digest === previous.digest) return "上次部署未完成，重新核对已写入的产物";
    return;
  }
  return reconcileCommit(previous, head, tip, digest);
}
