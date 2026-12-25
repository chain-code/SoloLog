import { z } from "zod";
import { ABILITY_TYPES } from "./libraries.ts";
import { resourceRef, validWebAddress } from "./resources.ts";

const url = z.string().max(4096).refine(validWebAddress);
const scope = z.object({binding:z.uuid()}).strict();

export const libraryActions = {
  "library.summarizeAbility":scope.extend({
    ref:resourceRef.extend({type:z.enum(ABILITY_TYPES),id:z.uuid()}),version:z.string().min(1).max(64),
  }),
  "library.summarize": scope.extend({
    type:z.enum(["bookmark","tool"]), title:z.string().max(512).optional(), url:url.optional(),
    fileName:z.string().trim().min(1).max(255).regex(/^[^\\/:]+$/).optional(), platform:z.string().max(128).optional(),
  }).refine(item => item.url ? !item.fileName : item.type==="tool" && !!item.fileName, "请选择一个网址或工具文件"),
  "library.check":scope.extend({ref:resourceRef, version:z.string().min(1).max(64)}),
};
