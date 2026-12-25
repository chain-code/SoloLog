import { readFile } from "node:fs/promises";
import path from "node:path";
import { verifyTheme } from "./bundle.ts";
import { sha256Hex } from "../util/hash.ts";

/** WEB-01 随离线主题提供的只读示例。内容和摘要均来自同一主题包。 */
export async function example(directory?:string) {
  if (!directory) throw new Error("未找到只读站点示例");
  await verifyTheme(directory);
  const manifest = JSON.parse(await readFile(path.join(directory,"manifest.json"),"utf8"));
  const text = await readFile(path.join(directory,"example.html"),"utf8");
  if (manifest.files["example.html"]!==sha256Hex(text)) throw new Error("只读站点示例与主题不符");
  return text;
}
