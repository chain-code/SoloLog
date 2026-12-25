import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { credential } from "../jobs/runner.ts";
import { parseFrontMatterInner, readDocProps } from "../vault/frontMatter.ts";
import { splitFile } from "../vault/frontMatterEdit.ts";
import { isInsideRoot } from "../vault/paths.ts";

import { binaryFile, readBlob, stop } from "../git/objects.ts";

export interface Issues { credentials: string[]; sensitive: string[] }

const restricted = /^(?:capabilities|inbox|agents|workflows|\.solobase\/(?:origins|capabilities))\/|^skills\/[^/]+\/(?!SKILL\.md$)|^tools\/.+\.(?!md$|json$)/i;

/** 只校验仓内相对路径。是否忽略文件由 Git 判断。 */
export function allowedPath(name: string) {
  return !!name && !path.isAbsolute(name) && !name.split("/").includes("..");
}

const privateData = /"private"\s*:\s*true|"(?:notes?|memo)"\s*:\s*"[^"]+/i;
const draft = /^\s*draft\s*:\s*["']?(?:true|yes|1)\b|"draft"\s*:\s*true/im;

/** 仅正式文章头的 draft 控制站点发布。归属判断用原始路径，不能用带提交号的展示标签。 */
function sensitiveHeader(key: string, inner: string) {
  const { fields, error } = parseFrontMatterInner(inner);
  if (error) return true;
  if (!readDocProps(fields).private) return draft.test(inner);
  return !key.startsWith("docs/") || /\/_index\.md$/i.test(key);
}

function inspectText(issues: Issues, key: string, label: string, text: string, first = true) {
  if (credential(text)) issues.credentials.push(label);
  const { inner, body } = first && /\.md$/i.test(key) ? splitFile(text) : {inner:null,body:text};
  const marked = inner !== null && sensitiveHeader(key, inner);
  if (marked || privateData.test(text) || draft.test(body)) issues.sensitive.push(label);
  return body.slice(-256);
}

/** 长文章头可能跨块。读到完整结束行后只保留正文尾部，不把上一块的文章头当作正文复查。 */
function textScanner(issues: Issues, name: string) {
  const decoder = new StringDecoder("utf8");
  let first = true;
  let tail = "";
  return (bytes:Buffer, last:boolean) => {
    const text = tail + (last ? decoder.end(bytes) : decoder.write(bytes));
    if (first && !last && /\.md$/i.test(name) && /^\uFEFF?---\r?\n/.test(text) && !/\n---\r?\n/.test(text)) {
      tail = text;
      return;
    }
    tail = inspectText(issues,name,name,text,first);
    first = false;
  };
}

export function checkSize(name: string, size: number, remote: string) {
  // https://docs.github.com/en/repositories/working-with-files/managing-large-files/about-large-files-on-github
  if (/(?:@|\/\/)github\.com[:/]/i.test(remote) && size > 100 * 1024 * 1024) {
    stop(`${name} 超过 GitHub 普通 Git 文件限制 100 MiB，未跳过原件`);
  }
}

async function localFile(root: string, name: string) {
  if (!allowedPath(name)) stop("路径不在资料仓库里");
  const file = path.join(root, ...name.split("/"));
  if (!isInsideRoot(await realpath(root), await realpath(file))) stop(name + " 指向资料仓库以外");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) stop(name + " 不是独立普通文件，请核对链接");
  return { file, stat };
}

/** 仅在 Git 暂存结果与原始字节不同时复验。只接受原文未变且 Git 恰好将 CRLF 转为 LF。 */
export async function normalizedLineEndings(root: string, name: string, original: string, staged: string) {
  const { file } = await localFile(root, name);
  const bytes = await readFile(file);
  if (binaryFile(name, bytes) || !bytes.includes("\r\n")) return false;
  const algorithm = original.length === 64 ? "sha256" : "sha1";
  const id = (data: Buffer) => createHash(algorithm).update("blob " + data.length + "\0").update(data).digest("hex");
  const normalized = Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
  return id(bytes) === original && id(normalized) === staged;
}

/** Git 原件对象 ID 由文件内容和长度确定。按块核对，不把工具原件加载为完整字符串。 */
export async function inspectFile(root: string, name: string, remote: string, algorithm: string, issues: Issues) {
  const {file, stat} = await localFile(root, name);
  checkSize(name, stat.size, remote);
  const hash = createHash(algorithm).update("blob " + stat.size + "\0");
  if (restricted.test(name)) issues.sensitive.push(name);
  const inspect = textScanner(issues, name);
  let read = 0;
  let binary = false;
  for await (const value of createReadStream(file)) {
    const bytes = value as Buffer;
    hash.update(bytes);
    binary ||= binaryFile(name, bytes);
    if (binary) continue;
    read += bytes.length;
    inspect(bytes, read === stat.size);
  }
  return hash.digest("hex");
}

/** 只读已暂存或待推变更携带的 Git 对象，删除不取原文。 */
export async function auditObject(repo: string, key: string, id: string, label: string, issues: Issues, remote: string) {
  if (id.startsWith("gitlink:")) return;
  if (restricted.test(key)) issues.sensitive.push(label);
  const bytes = await readBlob(repo, id);
  checkSize(label, bytes.length, remote);
  if (!binaryFile(key, bytes)) inspectText(issues, key, label, bytes.toString("utf8"));
}
