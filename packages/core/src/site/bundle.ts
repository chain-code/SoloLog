import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export const SITE_VERSIONS = { hextra: "v0.13.0", hugo: "v0.172.4+withdeploy" } as const;
export const HEXTRA_COMMIT = "adf732f8d97cb8e149d4aba232a449d41cd9e38c";
const FORMAT = 1;
const manifest = z.object({
  version: z.string().min(1),
  hugo: z.literal(SITE_VERSIONS.hugo),
  hextra: z.literal(SITE_VERSIONS.hextra),
  commit: z.literal(HEXTRA_COMMIT),
  format: z.literal(FORMAT),
  files: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)),
}).strict();

const required = [
  "hugo.toml",
  "themes/hextra/LICENSE",
  "themes/hextra/layouts/baseof.html",
  "themes/solobase/layouts/home.html",
  "themes/solobase/layouts/docs/single.html",
  "themes/solobase/assets/css/reading.css",
];

async function inventory(root: string, dir: string, files: Record<string, string>): Promise<void> {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    const key = path.relative(root, file).split(path.sep).join("/");
    if (item.isDirectory()) {
      await inventory(root, file, files);
    } else if (!item.isFile()) {
      throw new Error(`主题资源不能是链接或特殊文件：${key}`);
    } else if (key !== "manifest.json") {
      files[key] = createHash("sha256").update(await readFile(file)).digest("hex");
    }
  }
}

/** WEB-01 清单在离线包外框内，不放进 static/。只遍历实际文件，不把清单里的路径用于读盘。 */
export async function makeManifest(directory: string, version: string) {
  const files: Record<string, string> = Object.create(null);
  await inventory(directory, directory, files);
  for (const key of required) {
    if (!files[key]) throw new Error(`主题包缺少 ${key}`);
  }
  return { ...SITE_VERSIONS, version, format: FORMAT, commit: HEXTRA_COMMIT, files };
}

export async function verifyTheme(directory: string) {
  const file = path.join(directory, "manifest.json");
  if (!(await lstat(directory)).isDirectory() || !(await lstat(file)).isFile()) {
    throw new Error("主题目录和清单不能使用链接");
  }
  const { version, files } = manifest.parse(JSON.parse(await readFile(file, "utf8")));
  const actual = await makeManifest(directory, version);
  for (const key of new Set([...Object.keys(files), ...Object.keys(actual.files)])) {
    if (files[key] !== actual.files[key]) throw new Error(`主题资源与清单不符：${key}`);
  }
  return { version, ...SITE_VERSIONS };
}
