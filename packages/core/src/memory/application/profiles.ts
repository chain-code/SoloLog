import { z } from "zod";
import type { CommandArgs } from "../../contract/commands.ts";
import { conflict } from "../../contract/errors.ts";
import { memoryProfile,modelEndpoint,type MemoryDeploy } from "../../contract/memory.ts";
import type { SecretCipher } from "../../settings/secrets.ts";
import { localUrl,type Target } from "../domain/deploy.ts";

const saved=memoryProfile.extend({sealed:z.string().min(1).optional(),tested:z.string().optional()});
export const modelProfiles=z.array(saved).min(1);
export type Profiles=z.infer<typeof modelProfiles>;

export function profilesFor(plan:MemoryDeploy,profiles:Profiles=[{id:"ollama",name:"本机 Ollama",url:localUrl,model:plan.model}]){
  return profiles;
}

/** 首项是当前生效的配置。渲染进程只接收令牌是否存在。 */
export function publicModels(profiles:Profiles){
  return {
    active:profiles[0].id,
    profiles:profiles.map(({id,url,name,model,sealed,tested})=>({id,url,name,model,key:!!sealed,local:modelEndpoint(url)!.local,tested})),
  };
}

function protection(cipher?:SecretCipher){
  if(!cipher?.available()) conflict("系统加密不可用，无法保存或读取令牌");
  return cipher;
}

function openToken(cipher:SecretCipher|undefined,sealed:string,url:string){
  const safe=protection(cipher);
  try{
    const plain=safe.decrypt(Buffer.from(sealed,"base64"));
    if(plain.startsWith(url+"\n")) return plain.slice(url.length+1);
  }catch{ /* 系统密钥已变更或本机密文损坏 */ }
  conflict("已保存的令牌无法用于该地址，请更换令牌");
}

export function modelTarget(input:CommandArgs<"memory.models">,profiles:Profiles,cipher?:SecretCipher):Target{
  const dest=modelEndpoint(input.url);
  if(!dest) conflict("请核对模型服务地址");
  const stored=profiles.find(p=>p.id===input.id);
  if(input.id && !stored) conflict("配置已变更，请刷新");
  const url=dest.base;
  if(dest.local) return {url};
  if(input.token) return {url,token:input.token};
  if(!stored?.sealed || stored.url!==url) conflict("请填写当前服务的访问令牌");
  return {url,token:openToken(cipher,stored.sealed,url)};
}

export function selectProfile(input:CommandArgs<"memory.testModel">,profiles:Profiles,target:Target,id:string,cipher?:SecretCipher):Profiles{
  const others=profiles.filter(p=>p.id!==id);
  if(others.some(p=>p.name===input.name)) conflict("配置名称重复");
  const {url,token}=target;
  const sealed=token?Buffer.from(protection(cipher).encrypt(url+"\n"+token)).toString("base64"):undefined;
  return [{id,name:input.name,model:input.model,url,sealed,tested:new Date().toISOString()},...others];
}
