import { emptySkill } from "../contract/workspace.ts";
import { implementation } from "./catalog/implementation.ts";
import type { AiTool } from "../contract/ai.ts";
import { packagePath } from "../vault/locations.ts";
import { AppError } from "../contract/errors.ts";
import type { ResourceRef } from "../contract/resources.ts";
import type { WorkspaceAccess } from "../vault/access.ts";
import type { createWorkspace } from "./application/collection.ts";
import { findItem, resources } from "./resources.ts";
import { readPackage } from "./catalog/packages.ts";
import { paths } from "./snapshots.ts";
import { source as librarySource } from "./application/changes.ts";
import { readDoc } from "../vault/docs.ts";
import { conflict, invalid, type WorkspaceFiles } from "../vault/workspace.ts";

interface Dependencies {
  access: WorkspaceAccess;
  workspace: Pick<ReturnType<typeof createWorkspace>, "save" | "draft">;
  write(binding:string, path:string, body:string, version:string): Promise<unknown>;
  show?(file:string): void;
}

function saveResult(workspace:Dependencies["workspace"]) {
  return async function save(binding:string, id:string, title:string, body:string) {
    const skill = emptySkill();
    try {
      await workspace.save({ binding,draft:{ id,type:"article",title,body,skill,folder:"",private:true,kind:"run" } });
    } catch (error) {
      if (!(error instanceof AppError && error.code === "conflict")) throw error;
      // 重启核对只认同一回执生成的原待办，用户编辑后绝不覆盖。
      const prior = await workspace.draft({ binding,id });
      if (prior.type !== "article" || !prior.private || prior.body !== body || prior.title !== title) throw error;
    }
  };
}

async function verifiedOriginal(files:WorkspaceFiles, ref:ResourceRef, version:string, path:string) {
  const item = await readPackage(files,"tool",ref.id);
  if (item.version !== version) conflict();
  const part = item.files.find(file => file.path === path);
  if (!part) invalid("没有这个工具原件");
  const key = await packagePath(files,paths(item)[1]) + "/" + part.path;
  const actual = await files.describe(key,part.path,part.purpose);
  if (actual.digest !== part.digest || actual.size !== part.size) conflict();
  return files.locate(key);
}

/** RUN-02、03、05。运行器只能引用正式资料，写回沿用文章和待办原有的冲突检查。 */
export function executionAccess({ access, workspace, write, show }: Dependencies) {
  const source = (binding: string) => access(binding,librarySource);

  const article = (binding: string, ref: ResourceRef) => access(binding, async files => {
    if (ref.type !== "article") invalid("只能追加到正式文章");
    const target = findItem(await resources(files),ref);
    const doc = await readDoc(files.root,target.path!);
    if (doc.kind !== "article" || doc.version !== target.version) conflict();
    return { path:doc.path, title:doc.title, version:doc.version, body:doc.body };
  });

  async function append(binding:string, ref:ResourceRef, version:string, text:string) {
    const current = await article(binding,ref);
    if (current.version !== version) conflict();
    await write(binding,current.path,current.body + "\n\n" + text,version);
  }

  const reveal = (binding:string, ref:ResourceRef, version:string, path:string) => access(binding, async files => {
    if (!show || ref.type !== "tool") invalid("无法定位工具原件");
    show(await verifiedOriginal(files,ref,version,path));
  });
  const detail=({binding,ref}:{binding:string;ref:ResourceRef},client:AiTool)=>access(binding,async files=>{
    const item=findItem(await resources(files,false,ref),ref);
    return implementation(files,item,client);
  });
  return { source,article,save:saveResult(workspace),append,reveal,detail };
}
