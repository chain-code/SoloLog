import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import dayjs from "dayjs";
import { AppError } from "../contract/errors.ts";
import { imageBaseName, URL_SPECIAL } from "../contract/names.ts";
import { runCommandLine } from "../jobs/process.ts";
import { docFile, docsRoot, type VaultContext } from "./docs.ts";
import { ensureDirInside, extensionOf, imageContentType, normalizeRelPath, resolveExistingFile } from "./paths.ts";

export interface VaultAsset {
  file: string;
  contentType: string;
}

/**
 * 内容资源（R-2）：资源协议 /vault/<相对仓库根目录的路径> 交来的路径。
 * 只放行 docs/ 下白名单里的图片（K-4、docs/architecture.md 3.6 节）。
 */
export async function resolveVaultAsset(vaultRoot: string, repoRelPath: string): Promise<VaultAsset> {
  const relative = normalizeRelPath(repoRelPath);
  if (!relative.startsWith("docs/")) {
    throw new AppError("bad_request", `只能读取 docs 目录里的资源：${relative}`);
  }
  const inner = relative.slice("docs/".length);
  const contentType = imageContentType(inner);
  if (!contentType) {
    throw new AppError("bad_request", `不支持的资源类型：${inner}`);
  }
  const file = await resolveExistingFile(path.join(vaultRoot, "docs"), inner);
  return { file, contentType };
}

/** 图片的扩展名：用原文件名的；不在白名单里（K-4）时报错 */
function imageExtension(name: string): string {
  const extension = extensionOf(name);
  if (!imageContentType(`x.${extension}`)) {
    throw new AppError("bad_request", `不支持的图片类型：${name}`);
  }
  return extension;
}

/** 设置里的图片目录（C-3）：相对文章所在的目录；"." 表示同一个目录；不能跑出去 */
function imageDirOf(setting: string): string {
  const value = setting.trim().replace(/\\/g, "/");
  if (!value || value === ".") {
    return "";
  }
  return normalizeRelPath(value);
}

/** 同一毫秒插了好几张图时，文件名最多试到 -100 */
const MAX_NAME_ATTEMPTS = 100;

/** 上传命令的输出里最后一行网址（C-3：和 Typora 的自定义命令约定相同） */
export function lastUrl(output: string): string | null {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^https?:\/\/\S+$/i.test(line));
  return lines.at(-1) ?? null;
}

/**
 * 插入图片（E-10），按设置的图片策略（C-3）：
 * - 存入仓库：写到 <文章所在目录>/<图片目录>/<文章文件名>-<时间戳>.<扩展名>，返回相对文章的路径；
 *   文件名按通用规则 5 整理，再去掉地址里有特殊意思的字符（正文里的地址不用转义）；同一毫秒插了好几张时依次加 -2、-3；
 *   图片目录一级一级建，每一级的真实位置都必须在 docs/ 里；
 * - 上传命令：存成临时文件，执行命令并把路径加在最后，取输出里最后一行网址；
 * - 内嵌：返回 data: 地址。
 * 返回正文里要写的图片地址。
 */
export async function insertImage(
  context: VaultContext,
  docPath: string,
  name: string,
  bytes: Uint8Array,
  now = new Date(),
): Promise<{ src: string }> {
  const extension = imageExtension(name);
  const { policy, dir, uploadCommand } = context.settings.image;

  if (policy === "inline") {
    const type = imageContentType(`x.${extension}`) ?? "application/octet-stream";
    return { src: `data:${type};base64,${Buffer.from(bytes).toString("base64")}` };
  }

  const stamp = dayjs(now).format("YYYYMMDDHHmmssSSS");
  if (policy === "command") {
    if (!uploadCommand.trim()) {
      throw new AppError("not_configured", "还没有设置图片的上传命令", { setting: "image.uploadCommand" });
    }
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "sololog-image-"));
    const file = path.join(temp, `image-${stamp}.${extension}`);
    try {
      await fs.writeFile(file, bytes);
      const { stdout } = await runCommandLine(uploadCommand, [file], { timeoutMs: 120_000 });
      const url = lastUrl(stdout);
      if (!url) {
        throw new AppError("internal", "上传命令没有输出图片的网址");
      }
      return { src: url };
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }

  const target = await docFile(context.vaultRoot, docPath);
  if (target.kind === "home") {
    throw new AppError("bad_request", "首页不在 docs 目录里，图片请用上传命令或内嵌");
  }
  const imageDir = imageDirOf(dir);
  if (URL_SPECIAL.test(imageDir)) {
    throw new AppError("bad_request", "设置里的图片目录名字里有空格或 # % ( ) 这类字符，插进正文的地址会失效，请在设置里换一个");
  }
  const baseName = imageBaseName(path.basename(target.file)) || "image";
  // 图片目录可能是指到别处的链接：每一级的真实位置都得在 docs/ 里，外面不会多出空目录（通用规则 4）
  const folder = await ensureDirInside(
    await fs.realpath(docsRoot(context.vaultRoot)),
    path.dirname(target.file),
    imageDir.split("/").filter(Boolean),
    "图片目录不在 docs 目录里，请检查设置里的图片目录",
  );
  for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
    const fileName = `${baseName}-${stamp}${attempt > 1 ? `-${attempt}` : ""}.${extension}`;
    const file = path.join(folder, fileName);
    try {
      await fs.writeFile(file, bytes, { flag: "wx" });
    } catch (error) {
      // 同一毫秒里别的插入已经用了这个名字：换下一个
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        continue;
      }
      throw error;
    }
    // 写成功了再告诉监听（监听停 0.3 秒才处理，来得及）：先记的话，撞名失败的那次收回记号时会把成功那次的也收掉
    context.watcher?.noteWrite(file, bytes);
    return { src: imageDir ? `${imageDir}/${fileName}` : fileName };
  }
  throw new AppError("conflict", "图片的文件名重复，请重试");
}
