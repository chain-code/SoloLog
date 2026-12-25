import { z } from "zod";
import { AppError,conflict } from "../../contract/errors.ts";
import { memoryProfile } from "../../contract/memory.ts";
import { extraBody,modelArgs,type Target } from "../domain/deploy.ts";
import { waitApi,type Docker } from "./docker.ts";

const catalog=z.object({data:z.array(z.object({
  id:z.string(),tags:z.array(z.string()).optional(),ctx_len:z.number().nullish().transform(value=>Number(value)||0),
}))});
const completion=z.object({choices:z.array(z.object({message:z.object({content:z.string()})})).min(1)});
const recall=z.object({results:z.array(z.object({document_id:z.string().nullish(),text:z.string()}))});

async function request(target:Target,path:string,body?:unknown){
  const headers:Record<string,string>={};
  if(target.token) headers.Authorization="Bearer "+target.token;
  if(body) headers["Content-Type"]="application/json";
  const url=new URL(target.url);
  if(url.hostname==="host.docker.internal") url.hostname="127.0.0.1";
  const base=url.href;
  const response=await fetch(base+path,{
    headers,redirect:"error",signal:AbortSignal.timeout(body?90000:15000),
    ...(body?{method:"POST",body:JSON.stringify(body)}:{}),
  }).catch(()=>{throw new AppError("not_configured","连接失败或超时，请检查服务地址和网络");});
  if(response.status===401 || response.status===403) conflict("令牌验证失败（"+response.status+"），请核对权限或更换令牌");
  if(!response.ok) conflict("请求失败（HTTP "+response.status+"），请核对模型、接口及额度");
  return response.json().catch(()=>null) as Promise<unknown>;
}

function textModel({id,tags}:z.infer<typeof catalog>["data"][number]){
  if(!memoryProfile.shape.model.safeParse(id).success) return false;
  if(tags?.length) return tags.includes("文本生成");
  return !/embed|rerank|whisper|tts|^bge-|^dall-e/i.test(id);
}

export async function listModels(target:Target){
  const data=catalog.safeParse(await request(target,"/models?limit=-1"));
  if(!data.success) conflict("无法读取模型列表，可手动输入模型 ID");
  const models=data.data.data.filter(textModel).map(({id,ctx_len})=>({id,context:ctx_len}));
  if(!models.length) conflict("未找到可用的文本模型，可手动输入模型 ID");
  return models;
}

async function structured(target:Target,model:string){
  const reply=completion.safeParse(await request(target,"/chat/completions",{
    model,messages:[{role:"user",content:'仅返回 JSON 对象 {"ok":true}，无需解释。'}],
    response_format:{type:"json_object"},max_tokens:256,stream:false,...extraBody(model),
  }));
  const content=reply.success?reply.data.choices[0].message.content:"";
  if(!/^\s*\{\s*"ok"\s*:\s*true\s*\}\s*$/.test(content)) conflict("结构化输出验证失败，请选择支持 JSON 的文本模型");
}

async function probe(port:number,stage:(value:string)=>void){
  const local={url:"http://127.0.0.1:"+port+"/v1/default/banks/sololog-demo/memories"};
  stage("正在用虚构样例验证记忆提取");
  const item={document_id:"sample-1",content:"在虚构的星河项目里，我叫林小青。以后每周五请把本周的进度报告整理成中文表格。"};
  const result=await request(local,"",{items:[item],async:false});
  if(!z.object({success:z.literal(true)}).safeParse(result).success) conflict("样例提取失败，请核对模型");
  stage("正在验证本机召回");
  const found=recall.safeParse(await request(local,"/recall",{query:"林小青要求星河项目的周报在何时以什么形式提交？",budget:"low",max_tokens:500}));
  if(!found.success || !found.data.results.some(row=>row.document_id===item.document_id && row.text.trim())) conflict("未能召回样例，请核对模型输出");
}

/** 一次性空实例。没有正式卷、正式库和控制台，只开放随机回环端口。 */
export async function probeModel(run:Docker,image:string,target:Target,model:string,stage:(value:string)=>void){
  await structured(target,model);
  stage("正在启动隔离测试实例");
  const id=await run(["run","-d","--rm","--pull","never","-p","127.0.0.1::8888",
    "-e","HINDSIGHT_ENABLE_CP=false","-e","HINDSIGHT_API_ENABLE_AUTO_CONSOLIDATION=false",
    "-e","HINDSIGHT_API_LLM_MAX_RETRIES=1","-e","HINDSIGHT_API_LLM_TIMEOUT=45",
    "-e","HINDSIGHT_API_RETAIN_MAX_COMPLETION_TOKENS=4096","-e","HINDSIGHT_API_LOG_LEVEL=warning",
    "-e","HF_HUB_OFFLINE=1","-e","TRANSFORMERS_OFFLINE=1","-e","OMP_NUM_THREADS=2",
    ...modelArgs(model,target),image],target.token);
  if(!z.hash("sha256").safeParse(id).success) conflict("临时实例标识异常");
  try{
    const address=await run(["port",id,"8888/tcp"]);
    const port=Number(/^127\.0\.0\.1:(\d+)$/.exec(address)?.[1]);
    if(!port) conflict("无法核对测试端口");
    await waitApi(port);
    await probe(port,stage);
  }finally{
    await run(["rm","-f",id]);
  }
}
