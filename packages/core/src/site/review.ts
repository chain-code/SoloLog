import { addressKey } from "./routes.ts";

import { credential } from "../util/credential.ts";

function contains(text:string,token:string) {
  if (/^\w+$/.test(token)) return new RegExp("\\b"+token+"\\b").test(text);
  if (text.includes(token) || text.includes(encodeURI(token))) return true;
  return token.includes("/") && text.includes(encodeURI(addressKey(token)));
}

export function review(title:string,text:string,forbidden:string[]) {
  if (credential(text) || /(?:file:\/\/|[a-z]:\\\\|\.solobase\/|\/(?:Users|home)\/[^/]+\/)/i.test(text)) {
    throw new Error(`${title} 含凭据或本机地址，请修订后再发布`);
  }
  reviewPrivate(title,text,forbidden);
}

export function reviewPrivate(title:string,text:string,forbidden:string[]) {
  const privateText = forbidden.find(token=>contains(text,token));
  if (privateText) throw new Error(`${title} 含已撤下或私有内容「${privateText}」，请修订后纳入更新或撤下`);
}
