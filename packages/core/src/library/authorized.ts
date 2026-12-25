import type { AssetScope } from "./access.ts";
export type { AssetScope } from "./access.ts";
import { createDelivery } from "./intake/delivery.ts";
import { assetCaptureSchema, type AssetCapture, type CaptureResult } from "../contract/capture.ts";
import { AppError } from "../contract/errors.ts";
import type { ResourceDetail } from "../contract/library.ts";
import { type ResourceRef, type ResourceType, type WorkflowFields, reference, same } from "../contract/resources.ts";

import { resources } from "./resources.ts";
import { credential } from "../util/credential.ts";
import { localPath, relations } from "./relations/service.ts";
import { docsRoot, readDoc } from "../vault/docs.ts";
import { buildTree } from "../vault/tree.ts";
import type { VaultSession } from "../vault/session.ts";
import type { WorkspaceFiles } from "../vault/workspace.ts";
import { isPublic } from "../contract/visibility.ts";

export type { ArticleWrites } from "./application/articles.ts";

export function articleTree(root:string) {
  return buildTree(docsRoot(root));
}

function denied(): never {
  throw new AppError("bad_request","资料不存在或当前登记未获许可");
}

function readable(scope: AssetScope, item: ResourceDetail) {
  return !!item.version && scope.read.includes(item.type) && (scope.includePrivate || isPublic(item))
    && !credential(item.title + "\n" + item.path);
}

function resolve(items: ResourceDetail[], ref: ResourceRef) {
  return items.find(item => same(item,ref) ||
    (item.type === "article" && ref.type === "article" && ref.id === "path:" + item.path)) ?? denied();
}

function description(item: ResourceDetail) {
  // 正文中的链接由关系接口复验两端后给出，不把隐藏目标的标题、路由带到摘要。
  const text = item.type === "article" ? item.description.replace(/\[[^\]]*\]\([^)]*\)/g,"") : item.description;
  return credential(text) ? "" : text;
}

function summary(item: ResourceDetail) {
  return { ...reference(item),title:item.title,folder:item.folder,description:description(item) };
}

function workflowFields(flow: WorkflowFields, allowed: ResourceDetail[]) {
  const { goal,input,steps } = flow;
  return { goal,input,steps:steps.map(({executor,action,output}) => ({
    action,output,executor: executor && allowed.some(r => same(r,executor)) ? executor : undefined,
  })) };
}

function configuration(item: ResourceDetail, allowed: ResourceDetail[]) {
  const draft = item.draft;
  if (draft?.agent) return { role:draft.agent.role,example:draft.agent.example };
  if (draft?.workflow) return workflowFields(draft.workflow,allowed);
  if (item.bookmark) {
    const { note:_note,...publicFields } = item.bookmark;
    return publicFields;
  }
  return draft?.tool ?? draft?.skill;
}

/** docs 的根节点不在目录列表里，不能漏掉根目录本身的限制。 */
export async function privateDocRoot(root:string) {
  try {
    const doc = await readDoc(root,"_index.md");
    return doc.props.private || !!doc.frontMatterError;
  } catch (error) {
    if (error instanceof AppError && error.code==="not_found") return false;
    throw error;
  }
}

export function readableMarkdown(body:string, path:string, visible:Set<string>) {
  return body.replace(/!?\[[^\]\n]*\]\(([^)\n]*)\)/g, (link, href: string) => {
    const url = href.split(/[?#]/)[0];
    if (!url || /^https?:\/\//i.test(url)) return link;
    return visible.has(localPath(url,path)) ? link : "";
  });
}

async function articleBody(files: WorkspaceFiles, item: ResourceDetail, allowed: ResourceDetail[]) {
  const { body } = await readDoc(files.root,item.path);
  const visible = new Set(allowed.filter(row => row.type === "article").map(row => row.path));
  return readableMarkdown(body,item.path,visible);
}

async function visibleResources(files:WorkspaceFiles,scope:AssetScope) {
  const privateRoot = !scope.includePrivate && await privateDocRoot(files.root);
  return (await resources(files)).filter(item=>(item.type!=="article" || !privateRoot) && readable(scope,item));
}

async function read(files: WorkspaceFiles, item: ResourceDetail, allowed: ResourceDetail[]) {
  const content = item.type === "article" ? await articleBody(files,item,allowed) : configuration(item,allowed);
  if (!content || credential(JSON.stringify(content))) denied();
  return { ...summary(item), content };
}

async function neighbors(files: WorkspaceFiles, items: ResourceDetail[], ref: ResourceRef, direction?: "incoming" | "outgoing") {
  const from = resolve(items,ref);
  const edges = await relations(files,items,from);
  return edges.filter(link => link.kind !== "manual" && !link.missing)
    .filter(link => !direction || link.incoming === (direction === "incoming"))
    .map(({ kind,target,incoming,title }) => ({ kind,target,incoming,title }));
}

async function receiptView(files: WorkspaceFiles, scope: AssetScope, result: CaptureResult): Promise<CaptureResult> {
  if (!result.target) return result;
  const target = result.target;
  if (!scope.read.includes(target.type)) return { status:"archived" };
  const item = (await visibleResources(files,scope)).find(candidate => same(candidate,target));
  return item ? result : { status:"archived" };
}

export function createAssets(session: VaultSession, root: () => Promise<string>) {
  const collect = createDelivery(session,root,denied,receiptView);
  async function query<T>(scope: AssetScope, select: (files: WorkspaceFiles, items: ResourceDetail[]) => Promise<T>) {
    if (!scope.read.length) denied();
    return session.registered(await root(),scope.sourceId,scope.verify,async files => {
      const visible = await visibleResources(files,scope);
      return select(files,visible);
    });
  }

  return {
    search: (scope: AssetScope, text: string, type?: ResourceType) => query(scope,async (_,items) => {
      if (type && !scope.read.includes(type)) denied();
      const term = text.trim().toLowerCase();
      return items.filter(item => !type || item.type === type).map(summary)
        .filter(item => [item.title,item.description].some(value => value.toLowerCase().includes(term)));
    }),
    read: (scope: AssetScope, ref: ResourceRef) => query(scope,(files,items) => read(files,resolve(items,ref),items)),
    relations: (scope: AssetScope, ref: ResourceRef, direction?: "incoming" | "outgoing") =>
      query(scope,(files,items) => neighbors(files,items,ref,direction)),
    async capture(scope: AssetScope, input: AssetCapture) {
      const parsed = assetCaptureSchema.parse(input);
      return collect(scope,parsed.requestId,parsed);
    },
    status: (scope: AssetScope, requestId: string) => collect(scope,requestId.trim()),
  };
}
