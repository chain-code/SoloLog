import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** 文件的版本号：全部字节的 sha256 前 16 位（docs/architecture.md 3.3 节）。 */
export function versionOf(data: string | Uint8Array): string {
  return sha256Hex(data).slice(0, 16);
}
