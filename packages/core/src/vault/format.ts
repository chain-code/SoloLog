import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { LIBRARIES } from "../contract/libraries.ts";

export const reservedNames = [".solobase", "inbox", "capabilities", ...LIBRARIES.slice(1).map(item => item.key)];
const format = z.object({ version: z.literal([1,2]), sourceId: z.uuid() }).strict();
const record = path.join(".solobase", "format.json");

interface FormatState {
  sourceId?: string;
  version?: 1|2;
  problem?: string;
}

async function readFormat(root: string): Promise<FormatState> {
  const file = path.join(root, record);
  try {
    if ((await lstat(file)).isFile()) {
      const state = format.parse(JSON.parse(await readFile(file, "utf8")));
      return state.version===2?state:{sourceId:state.sourceId};
    }
  } catch {
    // 不能把缺件、未知版本或中断写入当成待初始化的旧文库。
  }
  return { problem: ".solobase 格式记录缺失、损坏或不受支持，请先核对原件" };
}

/** WS-03、IN-01 仅盘点资料根，不碰 docs/ 中的原私有文章目录。 */
export async function inspectFormat(root: string): Promise<FormatState> {
  const entries = await readdir(root, { withFileTypes: true });
  const managed = entries.filter(item => reservedNames.includes(item.name.toLowerCase()));
  const collision = managed.find(item => !item.isDirectory() || !reservedNames.includes(item.name));
  if (collision) return { problem: `${collision.name} 与受管目录同名或为链接，请先核对` };
  if (managed.some(item => item.name === ".solobase")) return readFormat(root);
  if (managed.length) return { problem: `已有同名目录 ${managed.map(item => item.name).join("、")}，不能自动接管` };
  return {};
}

/** 只在持有可靠仓锁且完成交付隔离核验后调用。排他创建，不覆盖外部新增的目录或文件。 */
export async function initFormat(root: string, check: () => void): Promise<string> {
  const sourceId = randomUUID();
  check();
  await mkdir(path.join(root, ".solobase"));
  check();
  await writeFile(path.join(root, record), JSON.stringify({ version: 1, sourceId }) + "\n", { flag: "wx" });
  return sourceId;
}
