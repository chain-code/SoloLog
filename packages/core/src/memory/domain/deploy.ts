import { HINDSIGHT_IMAGE, HINDSIGHT_VERSION, type MemoryDeploy } from "../../contract/memory.ts";

export type Target={url:string;token?:string};
export const localUrl="http://host.docker.internal:11434/v1";

export function extraBody(model:string){
  return /^qwen3\.8-/i.test(model)?{chat_template_kwargs:{enable_thinking:false}}:{};
}

export function modelArgs(model:string,target:Target){
  const flags=["-e","HINDSIGHT_API_LLM_PROVIDER="+(target.token?"openai":"ollama"),
    "-e","HINDSIGHT_API_LLM_BASE_URL="+target.url,"-e","HINDSIGHT_API_LLM_MODEL="+model];
  if(target.token){
    flags.push("-e","HINDSIGHT_API_LLM_API_KEY");
    const extra=extraBody(model);
    if("chat_template_kwargs" in extra) flags.push("-e","HINDSIGHT_API_LLM_EXTRA_BODY="+JSON.stringify(extra));
  }
  return flags;
}

/** 引导部署和复制命令共用同一组无凭据的参数。 */
export function deployment(plan:MemoryDeploy, image=HINDSIGHT_IMAGE+":"+HINDSIGHT_VERSION, volume=plan.name+"-data", target:Target={url:localUrl}) {
  return [
    "run","-d","--name",plan.name,"--restart",plan.automatic?"unless-stopped":"no",
    "-p","127.0.0.1:"+plan.api+":8888","-p","127.0.0.1:"+plan.console+":9999",
    "-v",volume+":/home/hindsight/.pg0",
    ...modelArgs(plan.model,target),image,
  ];
}
