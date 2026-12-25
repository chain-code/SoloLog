import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";

import { credential } from "../jobs/runner.ts";
import { isTempFile } from "../util/fsx.ts";
import { parseFrontMatterInner, readDocProps } from "../vault/frontMatter.ts";
import { splitFile } from "../vault/frontMatterEdit.ts";
import { GUIDE_FILE } from "../vault/guide.ts";
import { isInsideRoot } from "../vault/paths.ts";

import { binaryFile, readBlob, stop } from "../git/objects.ts";
export const originalFiles = ["_index.md", "CLAUDE.md", "AGENTS.md", GUIDE_FILE, "README.md", ".gitignore", ".gitattributes"];

export interface Issues { problems: string[]; sensitive: string[] }

const excluded = /(?:^|\/)(?:\.env(?:\..*)?|\.git|\.ssh|node_modules|\.cache|\.local|secrets?\.json|settings\.json|id_rsa|id_ed25519|[^/]+\.(?:p12|pfx|pem|key))(?:\/|$)/i;
const rootArea = /^(?:docs|bookmarks|tools|skills|agents|workflows|inbox|\.solobase)\//;
const restricted = /^(?:capabilities|inbox|agents|workflows|\.solobase\/(?:origins|capabilities))\/|^skills\/[^/]+\/(?!SKILL\.md$)|^tools\/.+\.(?!md$|json$)/i;

/** UP-01 旧文库仅允许 K-6 约定及文库本身。任何阶段都拒绝本机状态与秘密文件。 */
export function allowedPath(name: string) {
  return (originalFiles.includes(name) || rootArea.test(name)) && !name.startsWith(".solobase/capabilities/")
    && !isTempFile(name) && !excluded.test(name) && !/[\p{Cc}\\]|(?:^|\/)\.\.(?:\/|$)/u.test(name);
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
  if (credential(text)) issues.problems.push("发现疑似凭据，请核对 " + label);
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

/** Git 原件对象 ID 由文件内容和长度确定。按块核对，不把工具原件加载为完整字符串。 */
export async function inspectFile(root: string, name: string, remote: string, algorithm: string, issues: Issues) {
  const file = path.join(root, ...name.split("/"));
  if (name === GUIDE_FILE && !isInsideRoot(await realpath(root), await realpath(file))) stop(name + " 指向资料仓库以外");
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) stop(`${name} 不是独立普通文件，请核对链接`);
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

/** 即使文件已删除，也检查待推提交真正携带的对象。已核对过的相同原件不重读。 */
export async function auditObject(repo: string, key: string, id: string, label: string, issues: Issues, remote: string) {
  if (!allowedPath(key)) {
    issues.problems.push("范围外文件 " + label);
    return;
  }
  if (restricted.test(key)) issues.sensitive.push(label);
  const bytes = await readBlob(repo, id);
  checkSize(label, bytes.length, remote);
  if (!binaryFile(key, bytes)) inspectText(issues, key, label, bytes.toString("utf8"));
}
