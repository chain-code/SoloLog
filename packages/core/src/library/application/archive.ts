import { toolAdditions, archiveReceipts } from "./changes.ts";

import MarkdownIt from "markdown-it";
import type { CommandArgs } from "../../contract/commands.ts";
import { checkName, packagePlan, readPackage } from "../catalog/packages.ts";
import { sha256Hex, versionOf } from "../../util/hash.ts";
import { stageReceipt } from "../../vault/captureRecords.ts";
import { revise } from "../../vault/revision.ts";
import { articleName, resolveSectionDir } from "../../vault/docs.ts";
import { rebaseNoteLinks } from "../../vault/noteLinks.ts";
import { articleKey, articleLocation } from "../../vault/identities.ts";
import { renderTemplate } from "../../vault/template.ts";
import { commit, type Addition } from "../../vault/transaction.ts";
import { conflict, invalid, relativeName, type WorkspaceFiles } from "../../vault/workspace.ts";
import { destination, draftKey, resultOf } from "../catalog/records.ts";
import { attachmentKey, draftRecord, type DraftRecord } from "../intake/records.ts";

type Current = CommandArgs<"workspace.archive">;
const markdown = new MarkdownIt();
markdown.validateLink = () => true;

function checkImages(record: DraftRecord) {
  const known = new Set(record.files.map(item => item.path));
  for (const block of markdown.parse(record.input.body, {})) {
    for (const token of block.children ?? []) {
      if (token.type !== "image") continue;
      const url = String(token.attrGet("src") ?? "");
      if (/^https?:\/\//i.test(url)) continue;
      const name = decodeURIComponent(url.split(/[?#]/)[0]).replace(/^\.\//, "");
      if (!known.has(name)) invalid(`缺少待办图片：${name}`, "body");
    }
  }
}

async function articlePlan(files: WorkspaceFiles, record: DraftRecord, attachments: Addition[]) {
  const { folder, title, body, id, private: own } = record.input;
  if (!body.trim()) invalid("请填写文章正文", "body");
  if (!folder) invalid("请选择知识库中的目标目录", "folder");
  await resolveSectionDir(files.root, folder);
  checkImages(record);
  const name = articleName(title);
  const path = `${folder}/${name}`;
  const data = renderTemplate(title.trim(), own) + "\n" + (record.input.answer ? rebaseNoteLinks(body,folder) : body);
  // 将附件树与正文作为一组迁移，保持 Markdown 的相对地址，绝不覆盖现有图片。
  const outputs = attachments.map(item => ({ ...item, key: `docs/${folder}/${item.key}` }));
  outputs.push({ key: articleKey(id), data: JSON.stringify({ path, version: versionOf(data) }) });
  outputs.push({ key: "docs/" + path, data });
  return { additions: outputs, article: path };
}

async function plan(files: WorkspaceFiles, record: DraftRecord) {
  const { input } = record;
  if (!input.title.trim()) invalid("请填写名称", "title");
  if ((await destination(files, input)).hash !== record.destination) conflict("目标目录已变化，请重新选择");
  const attachments = [];
  for (const item of record.files) {
    const key = relativeName(item.path);
    const data = await files.verified(attachmentKey(input.id, key), item);
    attachments.push({ key, data });
  }
  if (input.type === "article") return articlePlan(files, record, attachments);
  await checkName(files, input);
  if ((await files.names(input.type + "s")).includes(input.id)) conflict("资料包目录已存在，请核对");
  const card = input.type === "tool" ? { added: Date.now() } : undefined;
  const entries = packagePlan(input, record.files, attachments, card);
  if (input.type !== "tool") return { additions: entries, article: undefined };
  return { additions: await toolAdditions(files,entries), article: undefined };
}

/** 重复点击、跨进程重试和异机查找都以同一个已核实的指向为准。 */
async function locateResult(files: WorkspaceFiles, input: Current) {
  const result = await resultOf(files, input.id);
  if (!result) return;
  if (result.version !== input.version || result.type === "discarded") conflict("待办已失效");
  const { id, type } = result;
  if (type !== "article") {
    await readPackage(files, type, id);
    return { id, type, path: "" };
  }
  const path = await articleLocation(files, id);
  if (!path) conflict("归档文章已失效，请核对");
  return { id, type, path };
}

async function complete(files: WorkspaceFiles, journal: string, sourceId: string, input: Current, discard: boolean) {
  const { id } = input;
  const { record, version } = await draftRecord(files, id);
  if (version !== input.version) conflict();
  const { additions, article } = discard ? { additions: [], article: undefined } : await plan(files, record);
  const type = discard ? "discarded" : record.input.type;
  additions.push(...archiveReceipts(id,version,type,article));
  const retire = record.files.map(item => ({ key: attachmentKey(id, item.path), digest: item.digest }));
  const original = await files.bytes(draftKey(id));
  if (!original || (await draftRecord(files, id)).version !== version) conflict();
  retire.push({ key: draftKey(id), digest: sha256Hex(original) });
  const before = new Map<string,Buffer>();
  const after = new Map<string,Buffer>();
  if (!await stageReceipt(files,id,discard ? "expired" : "archived",before,after)) {
    return commit(files, journal, sourceId, id, additions, retire);
  }
  before.set(draftKey(id),original);
  for (const item of record.files) {
    const key = attachmentKey(id,item.path);
    before.set(key,await files.verified(key,item));
  }
  await stageAdditions(files,additions,after);
  await revise(files,journal,sourceId,before,after);
}

// 归档与回执同批提交前，先排除占用。已有同名文件绝不能变成中断恢复的对象。
async function stageAdditions(files: WorkspaceFiles, additions: Addition[], after: Map<string,Buffer>) {
  for (const { key,data } of additions) {
    if (after.has(key) || await files.bytes(key)) conflict(`归档目标已存在：${key}`);
    after.set(key,Buffer.from(data));
  }
}

export async function archive(files: WorkspaceFiles, journal: string, sourceId: string, input: Current) {
  const previous = await locateResult(files, input);
  if (previous) return previous;
  await complete(files, journal, sourceId, input, false);
  const result = await locateResult(files, input);
  if (!result) conflict("归档结果待核实");
  return result;
}

export async function discard(files: WorkspaceFiles, journal: string, sourceId: string, input: Current) {
  if (await resultOf(files, input.id)) conflict("待办已处理");
  await complete(files, journal, sourceId, input, true);
}
