import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach,expect,it,vi } from "vitest";
import { createMemory } from "../src/memory/index.ts";
import { HINDSIGHT_IMAGE,memoryInputs,type MemoryBackup } from "../src/contract/memory.ts";
import { sha256Hex } from "../src/util/hash.ts";

const cli=vi.hoisted(()=>vi.fn());
vi.mock("execa",()=>({execa:cli}));
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});
const instance="a".repeat(64);
const projectId="12345678-1234-4123-b123-123456789012";
const bank="coding-agent::SoloLog";
const target=HINDSIGHT_IMAGE+":1.4.2";
const digest="sha256:"+"f".repeat(64);
const zip=Buffer.from("PK simulated");
const port=(n:number)=>[{HostIp:"127.0.0.1",HostPort:String(n)}];
const image=HINDSIGHT_IMAGE+":1.4.1";
async function fixture(){
  const dataDir=await mkdtemp(path.join(tmpdir(),"hs-service-"));
  const events:string[]=[];
  const calls:string[][]=[];
  const state={running:false,automatic:true,fail:""};
  let id=instance;
  let tag=image;
  const projects={list:async()=>[{id:projectId,root:"/work/SoloLog"}],project:async()=>({root:"/work/SoloLog"})};
  const cipher={available:()=>true,encrypt:(plain:string)=>Buffer.from(plain),decrypt:(value:Uint8Array)=>Buffer.from(value).toString()};
  let backup:MemoryBackup|null=null;
  const service=createMemory({dataDir,cipher,projects,backupStorage:async request=>{
    if(request) backup={...request.source,file:path.join(dataDir,"vault","hindsight.zip")};
    const file = backup && !request ? {...backup,version:"",at:"文件时间"} : backup;
    return {binding:projectId,root:path.join(dataDir,"vault"),branch:"main",backup:file,state:"changed" as const};
  },emit:e=>events.push(e.stage)});
  const plan={name:"test",model:"llama3",automatic:true,...await service.ports()};
  const run=async(args:string[])=>{
    const op=args[0];
    calls.push(args);
    if(op==="context") return "unix:///tmp/mock.sock";
    if(op==="ps") return instance+" "+image;
    if(op==="image") return args.includes("{{.Id}}")?"sha256:original":HINDSIGHT_IMAGE+"@"+digest;
    if(op==="port") return "127.0.0.1:19876";
    if(op==="run" && args.includes("--rm")) return "e".repeat(64);
    if(op==="create" && state.fail==="switch" && args.includes("HINDSIGHT_API_LLM_PROVIDER=openai")) throw Error("docker");
    if(op==="run" || op==="create"){
      tag=args.at(-1)!;
      id=args.includes("HINDSIGHT_API_LLM_PROVIDER=openai")&&tag===image?"d".repeat(64):args.some(a=>a.includes("-restore-"))?"c".repeat(64):tag===image?instance:"b".repeat(64);
      state.running=true;
      return id;
    }
    if(op==="rm" && args.at(-1)==="d".repeat(64)) id=instance;
    if(op==="rm" && args.at(-1)===instance && state.fail==="cleanup") throw Error("cleanup");
    if(op==="update") state.automatic=args.includes("--restart=unless-stopped");
    if(op==="stop") state.running=false;
    if(op==="start" && state.fail==="resume") throw Error("start");
    if(op==="start" || op==="restart") state.running=true;
    if(op==="container"){
      if(args.includes("{{.Image}}")) return "sha256:original";
      const drift=id==="d".repeat(64)?state.fail:"";
      return JSON.stringify({Id:id,Name:"/test",Config:{Image:tag},State:{Running:state.running},
        Mounts:[{Destination:"/home/hindsight/.pg0",Type:"volume",Name:drift==="volume"?"wrong":"test-data"}],
        HostConfig:{RestartPolicy:{Name:state.automatic?"unless-stopped":"no"},PortBindings:{"8888/tcp":port(drift==="api"?900:plan.api),"9999/tcp":port(drift==="console"?901:plan.console)}}});
    }
    if(op==="cp" && args[1].includes(":/tmp/")) await writeFile(args[2],zip);
    if(args.includes("sha256sum")) return state.fail==="backup"?"bad":sha256Hex(zip);
    return "";
  };
  cli.mockImplementation(async(exe:string,args:string[])=>({stdout:exe==="git"?path.resolve("SoloLog/.git"):await run(args[0]==="--host"?args.slice(2):args)}));
  const requests=vi.fn(async(address:string)=>{
    const url=new URL(address);
    if(url.pathname.endsWith("/models")) return Response.json({data:[{id:"embed",tags:["向量"]},{id:"Qwen3.8-27B-FP8",tags:["文本生成"],ctx_len:262144}]});
    if(url.pathname.endsWith("/chat/completions")) return Response.json({choices:[{message:{content:'{"ok":true}'}}]});
    if(url.port==="19876"){
      if(url.pathname.endsWith("/memories")) return Response.json({success:true});
      if(url.pathname.endsWith("/recall")) return Response.json({results:state.fail==="recall"?[]:[{document_id:"sample-1",text:"周五以中文表格交周报"}]});
      return Response.json({banks:[],total:0});
    }
    if(url.hostname==="api.github.com") return Response.json({draft:false,prerelease:false,tag_name:"v1.4.2"});
    if(url.pathname.endsWith("/banks")){
      const list=state.fail==="migration" && tag.includes("1.4.2")?[]:[{bank_id:bank},{bank_id:"personal"}];
      return Response.json({banks:list,total:list.length});
    }
    if(url.pathname.endsWith("/list")) return Response.json({items:[],total:0});
    return Response.json({status:"ok"});
  });
  vi.stubGlobal("fetch",requests);
  return {service,calls,state,events,requests,plan,cipher,dataDir};
}

it("MEM-06 MEM-08 不自动启动，手动接入后项目只读本库。解绑不操作容器，旧实例不能继续访问",async()=>{
  const {service,calls,requests}=await fixture();
  expect((await service.status()).state).toBe("unbound");
  expect(calls).toHaveLength(0);
  expect((await service.inspect()).choices[0].running).toBe(false);
  await service.bind({instance});
  expect((await service.status()).state).toBe("ready");
  expect((await service.banks({instance,projectId})).rows).toEqual([{id:bank,name:bank}]);
  expect((await service.banks({instance})).rows).toHaveLength(2);
  const input=memoryInputs["memory.list"].parse({instance,projectId,bank:"personal"});
  await expect(service.list(input)).rejects.toThrow(/不匹配/);
  expect(requests.mock.calls.some(([url])=>url.includes("/personal/"))).toBe(false);
  await service.manage({instance,action:"manual"});
  expect((await service.status()).host?.automatic).toBe(false);
  await service.manage({instance,action:"stop"});
  expect((await service.status()).state).toBe("stopped");
  await service.manage({instance,action:"start"});
  await service.manage({instance,action:"restart"});
  const before=calls.length;
  await service.manage({instance,action:"unbind"});
  expect(calls).toHaveLength(before);
  await expect(service.banks({instance})).rejects.toThrow(/更换/);
});


it("MEM-08 测试回执过期、换实例或重测失败后不能启动切换，失败备份不停止原服务",async()=>{
  const {service,plan,state,calls}=await fixture();
  await service.deploy(plan);
  const test=async()=>({instance,ticket:(await service.testModel(remote)).ticket,confirmed:true} as const);
  const first=await test();
  const clock=vi.spyOn(Date,"now").mockReturnValue(Date.now()+600001);
  try{await expect(service.applyModel(first)).rejects.toThrow(/重新测试/);}
  finally{clock.mockRestore();}
  await expect(service.applyModel({...await test(),instance:"e".repeat(64)})).rejects.toThrow(/重新测试/);
  await expect(service.applyModel({...await test(),ticket:projectId})).rejects.toThrow(/重新测试/);
  const old=await test();
  state.fail="recall";
  await expect(service.testModel(remote)).rejects.toThrow(/召回/);
  await expect(service.applyModel(old)).rejects.toThrow(/重新测试/);
  state.fail="backup";
  await expect(service.applyModel(await test())).rejects.toThrow(/ZIP/);
  expect(calls.some(args=>args[0]==="stop")).toBe(false);
  expect((await service.status()).models?.active).toBe("ollama");
});


it("MEM-08 缺少 Docker、上下文不符、服务异常均不创建模型配置，未导出时没有记忆包",async()=>{
  const {service}=await fixture();
  cli.mockRejectedValueOnce(Object.assign(new Error(),{code:"ENOENT"}));
  expect((await service.inspect()).state).toBe("missing");
  cli.mockResolvedValueOnce({stdout:"tcp://outside"});
  expect((await service.inspect()).state).toBe("unsupported");
  cli.mockRejectedValueOnce(new Error());
  expect((await service.inspect()).state).toBe("unavailable");
  expect((await service.backupInfo()).backup).toBeNull();
  const schema=memoryInputs["memory.backup"];
  const input={instance,confirmed:true,binding:projectId,expected:null};
  expect(schema.safeParse(input).success).toBe(true);
  expect(schema.safeParse({...input,repo:"user/repo"}).success).toBe(false);
  expect(schema.safeParse({...input,expected:undefined}).success).toBe(false);
});

it("MEM-09 只为当前资料仓中校验值一致的记忆包显示导出信息，旧本机包不迁移",async()=>{
  const {service,dataDir,plan,state}=await fixture();
  await service.deploy(plan);
  const old=path.join(dataDir,"hindsight","hindsight.zip");
  const receipt=path.join(dataDir,"hindsight","backup.json");
  await writeFile(old,"本机旧包");
  expect((await service.backupInfo()).backup).toBeNull();
  const input={instance,confirmed:true,binding:projectId,expected:null} as const;
  const {backup}=await service.backup(input);
  expect(backup?.file).toBe(path.join(dataDir,"vault","hindsight.zip"));
  expect(await readFile(old,"utf8")).toBe("本机旧包");
  expect((await service.backupInfo()).backup).toEqual(backup);
  for(const other of [{...backup,digest:"f".repeat(64)},{...backup,file:old},{}]){
    await writeFile(receipt,JSON.stringify(other));
    expect((await service.backupInfo()).backup).toMatchObject({version:"",at:"文件时间"});
  }
  state.fail="backup";
  await expect(service.backup({...input,expected:sha256Hex(zip)})).rejects.toThrow(/校验/);
  expect((await readdir(path.dirname(old))).filter(file=>file.endsWith(".zip"))).toEqual(["hindsight.zip"]);
});

it("MEM-08 MEM-09 部署自动核验，在途任务拒绝并发写，升级独立备份失败不停止，成功才切换",async()=>{
  const {service,calls,state,plan}=await fixture();
  const deployment=service.deploy(plan);
  expect(()=>service.deploy(plan)).toThrow(/正在处理/);
  await deployment;
  const backup=await service.backup({instance,confirmed:true,binding:projectId,expected:null});
  expect(backup.backup).toMatchObject({digest:sha256Hex(zip),version:image});
  expect(await service.backupInfo()).toEqual(backup);
  const request={instance,version:"1.4.2",confirmed:true} as const;
  state.fail="backup";
  await expect(service.upgrade(request)).rejects.toThrow(/校验/);
  expect(calls.some(c=>c[0]==="stop")).toBe(false);
  state.fail="";
  await service.upgrade(request);
  expect(await service.backupInfo()).toEqual(backup);
  expect((await service.status()).host?.image).toBe(target+"@"+digest);
  expect(calls.filter(c=>c[0]==="run")).toHaveLength(2);
});

it("MEM-08 启动迁移后验证失败，原镜像只允许在新卷恢复",async()=>{
  const {service,calls,state,plan}=await fixture();
  await service.deploy(plan);
  state.fail="migration";
  await expect(service.upgrade({instance,version:"1.4.2",confirmed:true})).rejects.toThrow(/已用升级前/);
  expect(calls.some(c=>c.includes("restore") && c.includes("--yes"))).toBe(true);
  const rollback=calls.filter(c=>c[0]==="run").at(-1)!;
  expect(rollback.at(-1)).toBe(image);
  expect(rollback.join(" ")).toContain("test-restore-");
  expect(rollback.join(" ")).not.toContain("test-data:");
  expect((await service.status()).state).toBe("ready");
});


it.each(["volume","api","console"])("MEM-08 切换核对 %s 不匹配时只移除候选实例，重启原容器",async(fail)=>{
  const {service,plan,state,calls}=await fixture();
  await service.deploy(plan);
  const {ticket}=await service.testModel(remote);
  state.fail=fail;
  await expect(service.applyModel({instance,ticket,confirmed:true})).rejects.toThrow(/已恢复原/);
  expect(calls).toContainEqual(["rm","-f","d".repeat(64)]);
  expect((await service.status()).host).toMatchObject({instance,running:true,automatic:true,volume:"test-data"});
});
it("MEM-08 恢复失败明确备份位置，已保存后清理失败不回退",async()=>{
  const {service,plan,state}=await fixture();
  await service.deploy(plan);
  const {ticket}=await service.testModel(remote);
  state.fail="resume";
  await expect(service.applyModel({instance,ticket,confirmed:true})).rejects.toThrow(/恢复未完成.*before-model-.*\.zip/);
  const second=await fixture();
  await second.service.deploy(second.plan);
  second.state.fail="cleanup";
  const result=await second.service.testModel(remote);
  expect(await second.service.applyModel({instance,...result,confirmed:true})).toEqual({retired:false});
  expect((await second.service.status()).instance).toBe("d".repeat(64));
});

const remote={instance,url:"https://example.test:9120",token:"private-test-key",name:"AI+",model:"Qwen3.8-27B-FP8"};
it.each(["api","console"] as const)("MEM-08 已绑定实例的 %s 端口变化后拒绝查询或外发样例",async key=>{
  const {service,plan,requests}=await fixture();
  await service.deploy(plan);
  requests.mockClear();
  plan[key]=900;
  await expect(service.testModel(remote)).rejects.toThrow(/端口已变更/);
  expect(requests).not.toHaveBeenCalled();
});
it("MEM-08 隔离试提取和召回，确认前不重启，成功保留原卷、配置及受保护令牌",async()=>{
  const {service,calls,events,plan,dataDir}=await fixture();
  await service.deploy(plan);
  expect((await service.status()).models?.profiles[0].name).toBe("本机 Ollama");
  expect(await service.models({instance,url:remote.url,token:remote.token})).toEqual([{id:remote.model,context:262144}]);
  const {ticket}=await service.testModel(remote);
  expect(calls.find(c=>c.includes("--rm"))).not.toContain("-v");
  expect(calls.some(c=>c.includes("stop"))).toBe(false);
  expect(calls.some(c=>c.includes("rm")&&c.includes("e".repeat(64)))).toBe(true);
  expect(await service.applyModel({instance,ticket,confirmed:true})).toEqual({retired:true});
  expect(await readdir(path.join(dataDir,"hindsight"))).toContainEqual(expect.stringMatching(/^before-model-[0-9a-f]{8}\.zip$/));
  const active=(await service.status()).instance;
  expect(active).toBe("d".repeat(64));
  await service.manage({instance:active,action:"manual"});
  const result=await service.status();
  expect(result.models?.profiles).toHaveLength(2);
  const id=result.models!.active;
  expect(result.models?.profiles.find(p=>p.id===id)).toMatchObject({name:"AI+",model:remote.model,url:remote.url+"/v1",key:true});
  expect(result.host?.volume).toBe("test-data");
  const args=calls.find(c=>c[0]==="create")!;
  expect(args).toContain("HINDSIGHT_API_LLM_BASE_URL="+remote.url+"/v1");
  expect(args).toContain('HINDSIGHT_API_LLM_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}');
  expect(args).toContain("HINDSIGHT_API_LLM_API_KEY");
  expect(JSON.stringify([calls,events,result,await readFile(path.join(dataDir,"hindsight/binding.json"),"utf8")])).not.toContain(remote.token);
  await expect(service.applyModel({instance:active,ticket,confirmed:true})).rejects.toThrow(/测试/);
  await expect(service.models({instance:active,id,url:"https://other.test"})).rejects.toThrow(/令牌/);
  await service.models({instance:active,id,url:remote.url});
  expect(vi.mocked(fetch)).toHaveBeenLastCalledWith(remote.url+"/v1/models?limit=-1",expect.objectContaining({redirect:"error",headers:{Authorization:"Bearer "+remote.token}}));
  await service.upgrade({instance:active,version:"1.4.2",confirmed:true});
  expect((await service.status()).models).toEqual(result.models);
  expect(calls.filter(c=>c[0]==="run").at(-1)).toContain("HINDSIGHT_API_LLM_PROVIDER=openai");
});
it("MEM-08 非托管拒绝修改，失败测试清理样例，失败切换重启原容器并销毁回执",async()=>{
  const {service,calls,plan,state}=await fixture();
  await service.bind({instance});
  await expect(service.testModel(remote)).rejects.toThrow(/引导部署/);
  await service.manage({instance,action:"unbind"});
  await service.deploy(plan);
  state.fail="recall";
  await expect(service.testModel(remote)).rejects.toThrow(/召回/);
  expect(calls.at(-1)).toContain("e".repeat(64));
  state.fail="switch";
  const {ticket}=await service.testModel(remote);
  const input={instance,ticket,confirmed:true} as const;
  await expect(service.applyModel(input)).rejects.toThrow(/已恢复原/);
  expect((await service.status()).models?.profiles).toHaveLength(1);
  expect((await service.status()).host?.automatic).toBe(true);
  expect((await service.status()).state).toBe("ready");
  await expect(service.applyModel(input)).rejects.toThrow(/测试/);
});
