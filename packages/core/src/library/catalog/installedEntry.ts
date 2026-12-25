import { stringify } from "yaml";

import type { ResourceDetail } from "../../contract/library.ts";

import { skillEntry } from "./skill.ts";
import { editFrontMatterInner, joinFile, splitFile, withNewFrontMatter } from "../../vault/frontMatterEdit.ts";

export function installedEntry(resource:Pick<ResourceDetail,"draft">,name:string,paths:string[]) {
  const {body,skill} = resource.draft!;
  if (!body) return skillEntry(name,skill,paths);
  const file = splitFile(body);
  const header = {name,description:skill.scenario};
  if (file.inner===null) return joinFile(withNewFrontMatter(file,"---\n"+stringify(header)+"---\n"));
  return joinFile({...file,inner:editFrontMatterInner(file.inner,header,file.eol)});
}

