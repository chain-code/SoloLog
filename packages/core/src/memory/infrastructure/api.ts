import { z } from "zod";
import type { CommandArgs } from "../../contract/commands.ts";
import { AppError, conflict } from "../../contract/errors.ts";
import { MEMORY_PAGE_SIZE, memoryType, type MemoryType, type MemoryItem } from "../../contract/memory.ts";

const banks = z.object({banks:z.array(z.object({bank_id:z.string(),name:z.string().nullish()})),total:z.number()});
const optionalText=z.string().nullish().transform(value=>value??"");
const unit = z.object({
  id:z.string(), text:z.string(), type:z.string().nullish(), fact_type:z.string().nullish(),
  state:z.string().nullish(), invalidation_reason:optionalText, context:optionalText,
  edited_at:optionalText, date:optionalText, mentioned_at:z.string().nullish(),
  created_at:z.string().nullish(), document_id:optionalText,
  metadata:z.record(z.string(),z.unknown()).nullish(),
  source_memories:z.array(z.object({id:z.string(),text:z.string().nullish()})).nullish(),
  source_memory_ids:z.array(z.string()).nullish(),
});
const page = z.object({items:z.array(unit),total:z.number()});
const document = z.object({original_text:z.string().nullish()});
type List = CommandArgs<"memory.list">;
type Request = (url:string,options:RequestInit)=>Promise<Response>;
const base = "/v1/default/banks";
const bankPath=(bank:string)=>base+"/"+encodeURIComponent(bank);
const path=(key:{bank:string;id:string})=>bankPath(key.bank)+"/memories/"+encodeURIComponent(key.id);
type Unit=z.infer<typeof unit>;

function origin(meta:Unit["metadata"]){
  if(!meta) return "";
  return [meta.agent,meta.harness,meta.client,meta.source].find(value=>typeof value==="string")??"";
}
function sources(row:Unit){
  const facts=new Map(row.source_memories?.map(item=>[item.id,item.text??""]));
  for(const id of row.source_memory_ids??[]) if(!facts.has(id)) facts.set(id,"");
  return Array.from(facts,([id,text])=>({id,text}));
}
function normalize(row:Unit,created=false):MemoryItem {
  const kind = memoryType.safeParse(row.fact_type ?? row.type);
  if (!kind.success) throw new AppError("bad_request", "当前服务返回了不支持的记忆类型");
  return {
    id:row.id,type:kind.data,text:row.text,context:row.context,source:origin(row.metadata),
    edited:row.edited_at,time:(created?row.created_at:row.mentioned_at)??row.date,
    invalid:(row.state??"valid")!=="valid",reason:row.invalidation_reason,
    document:row.document_id,sources:sources(row),
  };
}
function listPath(input:List,limit:number,start:number,kind?:string){
  const params=new URLSearchParams({limit:String(limit),offset:String(start)});
  if(kind) params.set("type",kind);
  if(input.q) params.set("q",input.q);
  if(input.state!=="all") params.set("state",input.state);
  if(input.time==="created_at") params.set("time_field",input.time);
  return bankPath(input.bank)+"/memories/list?"+params;
}
function matches(label:string,tool:NonNullable<List["source"]>) {
  const value=label.toLowerCase();
  return value===tool || value.includes(tool==="dsh"?"deepseek":tool);
}
async function bySource(input:List,source:NonNullable<List["source"]>,
  get:(limit:number,start:number)=>Promise<z.infer<typeof page>>,counts:Record<MemoryItem["type"],number>){
  // list 没有按 metadata 过滤的参数。仅主动筛来源时分批查，不能只筛当前页。
  const items:MemoryItem[]=[];
  let start=0,total=0;
  let available:number;
  do {
    const data=await get(500,start);
    available=data.items.length ? data.total : 0;
    for(const row of data.items){
      const item=normalize(row,input.time==="created_at");
      if(!matches(item.source,source)) continue;
      counts[item.type]++;
      if(input.type && input.type!==item.type) continue;
      if(Math.floor(total/MEMORY_PAGE_SIZE)+1===input.page) items.push(item);
      total++;
    }
    start+=data.items.length;
  } while(start<available);
  return {items,total,counts};
}

export function hindsight(port:number,request:Request=fetch){
  return new Hindsight(port,request);
}
class Hindsight {
  readonly origin:string;
  readonly request:Request;
  constructor(port:number,request:Request){
    this.origin="http://127.0.0.1:"+port;
    this.request=request;
  }
  ready(){
    return this.request(this.origin+"/health/ready",{redirect:"error",signal:AbortSignal.timeout(3500)}).then(r=>r.ok,()=>false);
  }
  async #call<T>(schema:z.ZodType<T>,url:string,text?:string) {
    try {
      const response=await this.request(this.origin+url,{
        redirect:"error",signal:AbortSignal.timeout(12000),
        ...(text===undefined?{}:{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({text})}),
      });
      if(!response.ok) throw new AppError("bad_request","Hindsight 请求失败（HTTP "+response.status+"），请核对服务和记忆库");
      const data=schema.safeParse(await response.json());
      if(!data.success) throw new AppError("bad_request","Hindsight 响应格式不兼容，请核对服务版本");
      return data.data;
    } catch(e) {
      if(e instanceof AppError) throw e;
      throw new AppError("not_configured","无法连接本机 Hindsight，请检查容器和端口");
    }
  }
  async banks() {
    const result:{id:string;name:string}[]=[];
    let total:number;
    do {
      const data=await this.#call(banks,base+"?limit=100&offset="+result.length);
      total=data.total;
      if(!data.banks.length) break;
      for(const bank of data.banks) result.push({id:bank.bank_id,name:bank.name||bank.bank_id});
    } while(result.length<total);
    return result;
  }
  async list(input:List) {
    const {type,source,time}=input;
    const offset=(input.page-1)*MEMORY_PAGE_SIZE;
    const get=(limit:number,start:number,kind?:string)=>this.#call(page,listPath(input,limit,start,kind));
    const kinds = memoryType.options;
    const counts = Object.fromEntries(kinds.map(kind => [kind, 0])) as Record<MemoryType, number>;
    if(!source){
      const [data]=await Promise.all([get(MEMORY_PAGE_SIZE,offset,type),...kinds.map(async k=>{counts[k]=(await get(0,0,k)).total;})]);
      return {items:data.items.map(row=>normalize(row,time==="created_at")),counts,total:data.total};
    }
    return bySource(input,source,get,counts);
  }
  async get(input:{bank:string;id:string}) {
    const item=normalize(await this.#call(unit,path(input)));
    if(item.id!==input.id) conflict("记忆标识已变化，请刷新");
    return item;
  }
  async detail(input:CommandArgs<"memory.detail">) {
    const item=await this.get(input);
    if(item.document && ![".",".."].includes(item.document)){
      const doc=await this.#call(document,bankPath(input.bank)+"/documents/"+encodeURIComponent(item.document)).catch(()=>null);
      item.excerpt=doc?.original_text?.slice(0,600);
    }
    return item;
  }
  async save(input:CommandArgs<"memory.save">) {
    const current=await this.get(input);
    if(current.invalid || current.type==="observation") conflict("已失效的记忆和自动归纳只读");
    if(current.text===input.text) return current;
    if(current.text!==input.original || current.edited!==input.edited) conflict("记忆已在其他地方修改，请核对最新内容");
    return normalize(await this.#call(unit,path(input),input.text));
  }
}
