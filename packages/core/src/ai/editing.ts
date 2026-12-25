import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AiChange, AiReview } from "../contract/ai.ts";
import { AppError } from "../contract/errors.ts";
import { withoutImages } from "./conversations.ts";
import { checkBinding, configField, type MaterialAccess, type Materials, type Target } from "./materials.ts";

const text = z.string().trim().min(1).max(60_000);
const suggestion = z.union([
  z.object({ append:text }).strict(),
  z.object({ find:z.string().min(1), replace:text }).strict(),
  z.object({ clarify:text }).strict(),
  z.object({ review:z.enum(["delete","visibility","replaceFile","batch"]) }).strict(),
]);
type Suggestion = z.infer<typeof suggestion>;
const impact:Record<AiReview["action"],string> = {
  delete:"删除会移除当前资料，其他资料中指向它的引用可能失效。请核对后确认。",
  visibility:"更改公开范围会影响下次站点发布，当前线上内容不变。请在属性中核对后设置。",
  replaceFile:"替换文件会改变后续使用和下载的内容。请在工具详情中手动选择文件，核对后再保存。",
  batch:"批量覆盖可能丢失已有内容。这里只能打开所选目标，请逐项核对并确认保存。",
};

function parse(text:string): Suggestion {
  try {
    return suggestion.parse(JSON.parse(text));
  } catch {
    return { clarify:"未得到明确的单项修改，原件未更改。请说明需要替换的原文或追加的内容。" };
  }
}

function propose(original:string, edit:Exclude<Suggestion,{clarify:string}|{review:string}>):string {
  if ("append" in edit) {
    const separator = !original || original.endsWith("\n\n") ? "" : original.endsWith("\n") ? "\n" : "\n\n";
    return original + separator + withoutImages(edit.append);
  }
  const first = original.indexOf(edit.find);
  if (first < 0 || original.indexOf(edit.find, first+1) >= 0) {
    throw new AppError("conflict","未唯一匹配要替换的原文，请明确需要改动的段落");
  }
  return original.replace(edit.find,() => withoutImages(edit.replace));
}

interface Plan {
  binding:string;
  target:Target;
  change:AiChange;
  undo:boolean;
}

async function write(access:MaterialAccess,plan:Plan):Promise<string> {
  const { binding,target,change,undo } = plan;
  const { type,id,field,path } = target;
  const { version } = change;
  const value = undo ? target.original : change.proposed;
  checkBinding(access,binding);
  if (type === "article") return (await access.write(binding,path,value,version)).version;
  const current = { binding,ref:{type,id},version };
  if (type === "bookmark") return (await access.library.update({ ...current,note:value })).version;
  const draft = structuredClone(target.item!.draft!);
  const { parent,key } = configField(draft,field);
  Reflect.set(parent,key,value);
  return (await access.library.update({ ...current,draft })).version;
}

/** 只在宿主内存保留本轮对象、基线与反向修改。模型无法选对象或传路径。 */
export class Edits {
  readonly #plans = new Map<string,Plan>();

  prepare(materials:Materials,answer:string):{ text:string; change?:AiChange; review?:AiReview } {
    const { target,binding } = materials;
    if (!target) return { text:answer };
    const edit = parse(answer);
    if ("clarify" in edit) return { text:edit.clarify };
    const { type,id,title,path,field,version,original } = target;
    if ("review" in edit) {
      const action = edit.review;
      return { text:"「" + title + "」尚未修改。" + impact[action], review:{ action,type,id,title,path,field,version } };
    }
    const proposed = propose(original,edit);
    if (proposed === original) return { text:"内容没有变化。" };
    const change = { token:randomUUID(), type,id,title,path,field,version,original,proposed };
    this.#plans.set(change.token,{ binding,target,change,undo:false });
    const text = "append" in edit ? "追加内容\n\n" + edit.append : "将「" + edit.find + "」替换为「" + edit.replace + "」";
    return { text, change };
  }

  async commit(access:MaterialAccess, token:string, undo:boolean):Promise<AiChange> {
    const plan = this.#plans.get(token);
    if (!plan || undo !== plan.undo) throw new AppError("bad_request","此次修改已失效，请重新核对");
    this.#plans.delete(token);
    const version = await write(access,plan).catch(error => {
      // 忙碌在写入前拒绝。其他错误结果未知，禁止重复执行。
      if (undo && error instanceof AppError && error.code === "busy") this.#plans.set(token,plan);
      throw error;
    });
    const change = { ...plan.change, token:randomUUID(),version };
    if (!undo) this.#plans.set(change.token,{ ...plan,change,undo:true });
    return change;
  }
}
