import { expect, it, vi } from "vitest";
import { memoryInputs } from "../src/contract/memory.ts";
import { hindsight } from "../src/memory/infrastructure/api.ts";
import { deployment } from "../src/memory/domain/deploy.ts";

const key = { instance:"a".repeat(64), bank:"coding-agent::SoloLog", id:"fact" };
const base = { ...key, original:"旧正文", edited:"", text:"新正文" };
const row = { id:key.id, text:base.original, type:"world", state:"valid", document_id:"doc" };

it("MEM-06 正式分类与筛选传给官方列表，按库分页，来源不依赖推断正文", async () => {
  const list = vi.fn(async (_url:string) => Response.json({items:[{ ...row,type:undefined,fact_type:"world", metadata:{source:"codex"}}],total:15}));
  const api = hindsight(8888,list);
  const page = await api.list(memoryInputs["memory.list"].parse({ bank:key.bank, instance:key.instance, q:"示例", type:"world", page:2, time:"created_at" }));
  expect(page.items[0]).toMatchObject({type:"world",source:"codex"});
  const url = new URL(list.mock.calls[0]![0]);
  expect(url.pathname).toBe("/v1/default/banks/coding-agent%3A%3ASoloLog/memories/list");
  expect(Object.fromEntries(url.searchParams)).toMatchObject({q:"示例",state:"valid",time_field:"created_at",type:"world",offset:"10"});
});

it("MEM-07 保存前回读同库条目，只 PATCH 正文，不更新来源",async()=>{
  const calls:RequestInit[]=[];
  const api = hindsight(8888, async(url,options)=>{
    expect(url).toMatch(/memories\/fact$/);
    calls.push(options);
    return Response.json({...row,text:options.method==="PATCH"?base.text:base.original});
  });
  expect((await api.save(base)).text).toBe(base.text);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({method:"PATCH",body:JSON.stringify({text:base.text}),redirect:"error"});
});

it.each([{type:"observation"},{state:"invalidated"},{text:"他处修改"},{edited_at:"2026-12-23"}])("MEM-07 只读或冲突不写入 %j", async change=>{
  const request=vi.fn(async()=>Response.json({...row,...change}));
  await expect(hindsight(8888,request).save(base)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});

it("MEM-08 自行与引导部署使用同一组只监听本机的参数",()=>{
  const plan=memoryInputs["memory.deploy"].parse({name:"hindsight-local",api:8888,console:9999,model:"llama3",automatic:true});
  const args=deployment(plan);
  expect(args).toContain("127.0.0.1:8888:8888");
  expect(args).toContain("127.0.0.1:9999:9999");
  expect(args).toContain("hindsight-local-data:/home/hindsight/.pg0");
  for(const invalid of [{model:"x && exit"},{name:"-f"},{api:9999},{console:70000}]) expect(memoryInputs["memory.deploy"].safeParse({...plan,...invalid}).success).toBe(false);
});

it("MEM-06 来源筛选跨越列表页，不混入其他助手和缺少来源的记忆", async()=>{
  const request=vi.fn(async(url:string)=>{
    const offset=Number(new URL(url).searchParams.get("offset"));
    const items=offset?[{...row,id:"2",metadata:{agent:"claude-code"}}]:[row,{...row,id:"1",metadata:{source:"codex"}}];
    return Response.json({items,total:3});
  });
  const query=memoryInputs["memory.list"].parse({instance:key.instance,bank:key.bank,source:"claude",state:"all"});
  const result=await hindsight(8888,request).list(query);
  expect(result.items.map(x=>x.id)).toEqual(["2"]);
  expect(result.counts).toEqual({world:1,experience:0,observation:0});
  expect(request.mock.calls[1][0]).toContain("offset=2");
  expect(request.mock.calls[1][0]).not.toContain("state=");
});

it("MEM-06 MEM-07 归纳展示来源，文档不可用不影响详情，错误不回显正文",async()=>{
  const request=vi.fn(async(url:string)=>url.includes("documents")?new Response("隐私",{status:403}):
    Response.json({...row,type:"observation",source_memory_ids:["1","2"],source_memories:[{id:"1",text:"来源事实"}]}));
  const item=await hindsight(8888,request).detail(key);
  expect(item.sources).toEqual([{id:"1",text:"来源事实"},{id:"2",text:""}]);
  expect(item.excerpt).toBeUndefined();
  await expect(hindsight(8888,async()=>new Response("隐私",{status:403})).detail(key)).rejects.toThrow(/HTTP 403/);
  await expect(hindsight(8888,async()=>Response.json({text:"隐私"})).detail(key)).rejects.toThrow(/响应格式/);
  expect(memoryInputs["memory.detail"].safeParse({...key,bank:".."}).success).toBe(false);
});
