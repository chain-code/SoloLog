import {afterEach,expect,it,vi} from "vitest";
import {memoryInputs,modelEndpoint} from "../src/contract/memory.ts";
import {modelTarget,profilesFor,publicModels,selectProfile} from "../src/memory/application/profiles.ts";
import {deployment,localUrl,modelArgs} from "../src/memory/domain/deploy.ts";
import {listModels,probeModel} from "../src/memory/infrastructure/models.ts";

const instance="a".repeat(64);
const id="12345678-1234-4123-b123-123456789012";
const plan={name:"demo",model:"llama3",api:8080,console:9080,automatic:true};
const remote={url:"https://example.test/v1",token:"demo-key"};
const input={instance,name:"远端",model:"chat",...remote};
const cipher={available:()=>true,encrypt:(s:string)=>Buffer.from(s),decrypt:(b:Uint8Array)=>Buffer.from(b).toString()};
afterEach(()=>{vi.unstubAllGlobals();});

it("MEM-08 模型目标只允许纯净地址，本机映射到 Docker 主机，令牌和注入字段不混入地址",()=>{
  for(const url of ["http://localhost:11434","http://127.0.0.1:11434/v1/","http://[::1]:11434","http://host.docker.internal:11434/v1"]){
    expect(modelEndpoint(url)).toEqual({local:true,host:"host.docker.internal:11434",base:localUrl});
  }
  expect(modelEndpoint("https://example.test/proxy/v1/")).toEqual({local:false,host:"example.test",base:"https://example.test/proxy/v1"});
  for(const url of ["https:/x","http://example.test","https://x?a","https://x#","https://user:pw@host","https://x\\y","https://","https://a:99999","http://host.docker.internal.evil"]){
    expect(modelEndpoint(url)).toBeNull();
    expect(()=>modelTarget({url,instance},[])).toThrow(/地址/);
  }
  for(const patch of [{token:"a\nb"},{token:"a b"},{model:"-v"},{name:" "},{extra:true}]){
    expect(memoryInputs["memory.testModel"].safeParse({...input,...patch}).success).toBe(false);
  }
});
it("MEM-08 受保护令牌跟随原地址，拒绝冒用配置、损坏密文和不可用的系统密钥",()=>{
  const local=profilesFor(plan);
  const profiles=selectProfile(input,local,remote,id,cipher);
  const ref={id,instance,url:remote.url};
  expect(profilesFor(plan,profiles)).toEqual(profiles);
  expect(modelTarget({...ref,url:"https://example.test"},profiles,cipher)).toEqual(remote);
  expect(modelTarget({...ref,url:localUrl,token:"discard"},profiles,cipher)).toEqual({url:localUrl});
  expect(publicModels(profiles)).toMatchObject({active:id,profiles:[{id,key:true,local:false},{id:"ollama",key:false,local:true}]});
  expect(()=>modelTarget(ref,local,cipher)).toThrow(/配置/);
  expect(()=>modelTarget(ref,profiles)).toThrow(/系统加密/);
  expect(()=>modelTarget(ref,profiles,{...cipher,available:()=>false})).toThrow(/系统加密/);
  expect(()=>modelTarget(ref,profiles,{...cipher,decrypt:()=>{throw Error();}})).toThrow(/更换令牌/);
  expect(()=>modelTarget({instance,url:remote.url},profiles,cipher)).toThrow(/填写/);
  expect(()=>modelTarget({...ref,url:remote.url+"/x"},profiles,cipher)).toThrow(/填写/);
  expect(()=>modelTarget(ref,[{...profiles[0],url:remote.url,sealed:Buffer.from("other\nkey").toString("base64")}],cipher)).toThrow(/更换令牌/);
  expect(()=>selectProfile({...input,name:"本机 Ollama"},profiles,remote,id,cipher)).toThrow(/重复/);
  const changed=selectProfile(input,profiles,{url:localUrl},id);
  expect(changed).toHaveLength(2);
  expect(changed[0].sealed).toBeUndefined();
});
it("MEM-08 部署只携带目标、模型、密钥变量名和指定模型的推理选项",()=>{
  expect(deployment(plan)).toEqual(["run","-d","--name","demo","--restart","unless-stopped",
    "-p","127.0.0.1:8080:8888","-p","127.0.0.1:9080:9999","-v","demo-data:/home/hindsight/.pg0",
    "-e","HINDSIGHT_API_LLM_PROVIDER=ollama","-e","HINDSIGHT_API_LLM_BASE_URL="+localUrl,
    "-e","HINDSIGHT_API_LLM_MODEL=llama3","images.hindsight.ai/hindsight:1.4.1"]);
  expect(modelArgs("chat",remote)).toEqual(["-e","HINDSIGHT_API_LLM_PROVIDER=openai","-e","HINDSIGHT_API_LLM_BASE_URL="+remote.url,
    "-e","HINDSIGHT_API_LLM_MODEL=chat","-e","HINDSIGHT_API_LLM_API_KEY"]);
  expect(modelArgs("Qwen3.8-27B-FP8",remote).at(-1)).toBe('HINDSIGHT_API_LLM_EXTRA_BODY={"chat_template_kwargs":{"enable_thinking":false}}');
});
it("MEM-08 列表过滤非文本模型、处理缺失标签、鉴权、网络和不兼容响应，不泄露响应内容",async()=>{
  const request=vi.fn();
  vi.stubGlobal("fetch",request);
  request.mockResolvedValueOnce(Response.json({data:[{id:"invalid name"},{id:"audio",tags:["音频"]},{id:"chat"},{id:"bge-large"},{id:"qwen",tags:["文本生成"],ctx_len:8192}]}));
  expect(await listModels({url:localUrl})).toEqual([{id:"chat",context:0},{id:"qwen",context:8192}]);
  expect(request).toHaveBeenCalledWith("http://127.0.0.1:11434/v1/models?limit=-1",expect.objectContaining({headers:{},redirect:"error"}));
  for(const status of [401,403,500]){
    request.mockResolvedValueOnce(new Response("private",{status}));
    const error=await listModels(remote).catch((e:Error)=>e.message);
    expect(error).toContain(String(status));
    expect(error).not.toContain("private");
    expect(error).toContain(status===500?"HTTP":"令牌");
  }
  expect(request).toHaveBeenLastCalledWith(remote.url+"/models?limit=-1",expect.objectContaining({headers:{Authorization:"Bearer "+remote.token}}));
  request.mockResolvedValueOnce(new Response("bad")).mockResolvedValueOnce(Response.json({data:[]})).mockRejectedValueOnce(Error());
  await expect(listModels(remote)).rejects.toThrow(/无法读取/);
  await expect(listModels(remote)).rejects.toThrow(/未找到/);
  await expect(listModels(remote)).rejects.toThrow(/网络/);
});
it("MEM-08 只有有效 JSON、提取成功且召回样例非空才允许切换，错误时清理独立实例",async()=>{
  const container="e".repeat(64);
  const docker=vi.fn(async(args:string[])=>args[0]==="port"?"127.0.0.1:19998":container);
  const request=vi.fn();
  vi.stubGlobal("fetch",request);
  const test=()=>probeModel(docker,"image",remote,"chat",()=>{});
  request.mockResolvedValueOnce(Response.json({choices:[{message:{content:"no"}}]}));
  await expect(test()).rejects.toThrow(/结构化/);
  expect(docker).not.toHaveBeenCalled();
  const ok=()=>Response.json({choices:[{message:{content:'{"ok":true}'}}]});
  for(const response of [null,{results:[{document_id:"wrong",text:"text"}]},{results:[{document_id:"sample-1",text:" "}]}]){
    request.mockResolvedValueOnce(ok()).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({success:true})).mockResolvedValueOnce(Response.json(response));
    await expect(test()).rejects.toThrow(/召回/);
    expect(docker).toHaveBeenLastCalledWith(["rm","-f",container]);
  }
  expect(JSON.parse(request.mock.calls[1][1].body).stream).toBe(false);
  expect(request.mock.calls[3][0]).toBe("http://127.0.0.1:19998/v1/default/banks/sololog-demo/memories");
  expect(JSON.parse(request.mock.calls[3][1].body).async).toBe(false);
  expect(request.mock.calls[3][1].headers).not.toHaveProperty("Authorization");
  request.mockResolvedValueOnce(ok()).mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({success:false}));
  await expect(test()).rejects.toThrow(/提取失败/);
  request.mockResolvedValueOnce(ok());
  docker.mockResolvedValueOnce(container).mockResolvedValueOnce("0.0.0.0:9999");
  await expect(test()).rejects.toThrow(/端口/);
  expect(docker).toHaveBeenLastCalledWith(["rm","-f",container]);
  request.mockResolvedValueOnce(ok());
  docker.mockResolvedValueOnce("");
  await expect(test()).rejects.toThrow(/标识/);
});
