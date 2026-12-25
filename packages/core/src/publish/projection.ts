import { LIBRARIES, type LibraryKey } from "../contract/libraries.ts";
import type { PublicCount } from "../contract/publication.ts";
import type { ResourceRef } from "../contract/resources.ts";
import { SKILL_FIELDS } from "../contract/skillFields.ts";
import type { Source } from "../library/publication.ts";
import type { PublicArticle } from "../site/articles.ts";
import type { SiteBatch } from "../site/collection.ts";

import { PUBLIC_FIELDS, publicTitle, type ResourceCandidate } from "../site/resources.ts";

import { isPublic } from "../contract/visibility.ts";

export const libraryOf = (item:ResourceRef):LibraryKey => item.type==="article" ? "docs" : `${item.type}s`;
export interface Entry extends ResourceRef {
  title:string;
  route:string;
  page?:PublicArticle;
  skill?:SiteBatch["skills"][number];
  resource?:ResourceCandidate;
}

export function listed(item:Entry) {
  return !item.page?.section || !!item.page.body.trim();
}

export function statistics(all:Source[]):PublicCount[] {
  return LIBRARIES.map(({key:library})=>{
    const entries = all.filter(item => libraryOf(item)===library && !item.excludedSection && listed(item));
    const visible = entries.filter(isPublic).length;
    const own = entries.filter(item=>item.private).length;
    const excluded = entries.length-visible;
    const reasons = [];
    if (own) reasons.push(`自身私有 ${own}`);
    if (excluded>own) reasons.push(`上级私有 ${excluded-own}`);
    return {library,visible,excluded,reasons};
  });
}

/** 只输出公开阅读元数据，正文、角色指令和本机目录不作为组成文件外发。 */
export function project(item:Source):Entry {
  const {id,type,title,route,page,detail} = item;
  const entry = { id,type,title,route };
  if (page) return {...entry,page};
  if (!detail) throw new Error("缺少公开说明 " + title);
  const folders = detail.folder ? detail.folder.split("/") : [];
  const files = detail.files.filter(file=>!(type==="agent" && file.path==="instructions.md"))
    .map(file=>({displayName:file.path.split("/").at(-1)!,purpose:file.purpose,approved:true}));
  const base = {id,route,folders,state:"archived" as const,private:false,inherited:false,files};
  if (type==="skill" && detail.draft) {
    if (detail.draft.descriptionOnly) {
      return {...entry,skill:{...base,title,skill:detail.draft.skill,descriptionOnly:true,approved:["scenario"]}};
    }
    return {...entry,skill:{...base,title,skill:detail.draft.skill,approved:SKILL_FIELDS.map(field=>field.key)}};
  }
  return {...entry,resource:{...base,...fieldsOf(detail),added:detail.added}};
}

function fieldsOf({type,title,bookmark,draft}:NonNullable<Source["detail"]>) {
  if (type==="bookmark" && bookmark) {
    const fields = bookmark;
    return {type,fields,approved:PUBLIC_FIELDS.bookmarks};
  }
  if (!draft) throw new Error("缺少公开说明 " + title);
  return packageFields(draft);
}

function packageFields({type,title,...draft}:NonNullable<NonNullable<Source["detail"]>["draft"]>) {
  switch (type) {
    case "tool":
      if (!draft.tool) break;
      return {type,title,fields:draft.tool,approved:PUBLIC_FIELDS.tools};
    case "agent": {
      if (!draft.agent) break;
      const {role,example} = draft.agent;
      return {type,title,fields:{role,example,capabilities:[]},approved:PUBLIC_FIELDS.agents};
    }
    case "workflow":
      if (!draft.workflow) break;
      return {type,title,fields:draft.workflow,approved:PUBLIC_FIELDS.workflows};
  }
  throw new Error("缺少公开说明 " + title);
}

export function entries(batch:SiteBatch) {
  const result = new Map<string,Entry>();
  for (const page of batch.articles) {
    if (page.id) result.set(page.id,{id:page.id,type:"article",route:page.route,title:page.title,page});
  }
  for (const skill of batch.skills) {
    result.set(skill.id,{id:skill.id,type:"skill",route:skill.route,title:skill.title,skill});
  }
  for (const resource of batch.resources) {
    const {id,type,route} = resource;
    result.set(id,{id,type,route,title:publicTitle(resource),resource});
  }
  return result;
}

