import { createServer,type Server } from "node:net";
import { execa } from "execa";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { AppError,conflict } from "../../contract/errors.ts";
import { HINDSIGHT_IMAGE,type MemoryHost } from "../../contract/memory.ts";
import { hindsight } from "./api.ts";

export type Docker=(args:string[],token?:string)=>Promise<string>;
export const docker:Docker=async(args,token)=>{
  try {
    // -e 只传变量名。令牌只给当前 Docker 子进程，禁止拼进参数和错误消息。
    const env=token?{HINDSIGHT_API_LLM_API_KEY:token}:{};
    const result=await execa("docker",args,{env,windowsHide:true,timeout:900000,stdin:"ignore"});
    return result.stdout.trim();
  } catch(e){
    if(e instanceof Error && "code" in e && e.code==="ENOENT") throw new AppError("command_not_found","未找到 Docker，请安装 Docker Desktop");
    throw new AppError("not_configured","Docker 操作失败，请检查本机引擎、容器状态和端口");
  }
};

/** 用已核验的本机端点执行整次操作，防止中途切换到远端 context。 */
export async function dockerEngine(run:Docker=docker):Promise<Docker> {
  const endpoint=await run(["context","inspect","--format","{{.Endpoints.docker.Host}}"]);
  if(!/^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/.test(endpoint)) conflict("仅支持本机 Docker，请切换到本机上下文");
  return (args,token)=>run(["--host",endpoint,...args],token);
}

const info=z.object({
  Id:z.hash("sha256"), Name:z.string().refine(name=>!/-(before|failed)-[0-9a-f]{8}$/.test(name)), Config:z.object({Image:z.string()}),
  State:z.object({Running:z.boolean()}),
  Mounts:z.array(z.object({Destination:z.string(),Type:z.string(),Name:z.string().optional()})),
  HostConfig:z.object({
    RestartPolicy:z.object({Name:z.string()}),
    PortBindings:z.record(z.string(),z.array(z.object({HostIp:z.string(),HostPort:z.string()})).nullable()),
  }),
});
function publishedPort(ports:z.infer<typeof info>["HostConfig"]["PortBindings"],key:string){
  const values=ports[key];
  if(values?.length!==1 || values[0].HostIp!=="127.0.0.1") return 0;
  const n=Number(values[0].HostPort);
  return Number.isInteger(n) && n>0 && n<=65535?n:0;
}

export function hostInfo(raw:unknown):MemoryHost|null{
  const data=info.safeParse(raw);
  if(!data.success) return null;
  const {Id,Name,Config,State,Mounts,HostConfig}=data.data;
  const image=Config.Image;
  if(image.split(/[:@]/,1)[0]!==HINDSIGHT_IMAGE) return null;
  const volume=Mounts.find(m=>m.Type==="volume"&&m.Destination==="/home/hindsight/.pg0")?.Name;
  const api=publishedPort(HostConfig.PortBindings,"8888/tcp");
  const console=publishedPort(HostConfig.PortBindings,"9999/tcp");
  if(!volume || !api || !console || api===console) return null;
  return {instance:Id,name:Name.replace(/^\//,""),image,volume,api,console,running:State.Running,automatic:HostConfig.RestartPolicy.Name==="unless-stopped"};
}

export async function inspect(run:Docker,id:string){
  // 仅取连接与生命周期字段。禁止读取 Config.Env、命令行或容器输出作为日志。
  const format='{"Id":{{json .Id}},"Name":{{json .Name}},"Config":{"Image":{{json .Config.Image}}},"State":{"Running":{{.State.Running}}},"HostConfig":{"RestartPolicy":{{json .HostConfig.RestartPolicy}},"PortBindings":{{json .HostConfig.PortBindings}}},"Mounts":{{json .Mounts}}}';
  const raw=await run(["container","inspect","--format",format,id]);
  const host=hostInfo(JSON.parse(raw));
  if(!host || host.instance!==id) conflict("请核对官方镜像、本机端口及独立数据卷");
  return host;
}

export async function discover(run:Docker){
  const lines=await run(["ps","-a","--no-trunc","--format","{{.ID}} {{.Image}}"]);
  const ids=lines.split("\n").filter(l=>l.includes(" "+HINDSIGHT_IMAGE)).map(l=>l.split(" ")[0]);
  const rows=await Promise.all(ids.map(id=>inspect(run,id).catch(()=>null)));
  return rows.filter(row=>row!==null);
}
export async function waitReady(run:Docker,id:string) {
  const current=await inspect(run,id);
  await waitApi(current.api);
  return inspect(run,id);
}
export async function waitApi(api:number){
  for(let n=0;n<90;n++){
    if(await hindsight(api).ready()) return;
    await delay(2000);
  }
  throw new AppError("not_configured","服务尚未就绪。请稍后重新检测原容器，勿重复部署");
}
export async function available(run:Docker,volume:string){
  const names=(await run(["volume","ls","-q"])).split("\n");
  if(names.includes(volume)) conflict("同名数据卷已存在。请更换容器名或接入原容器");
}

function listen(server:Server,port:number){
  return new Promise<number>((resolve,reject)=>{
    server.once("error",()=>reject(new AppError("conflict","本机端口 "+port+" 不可用，请更换端口")));
    server.listen(port,"127.0.0.1",()=>{
      const address=server.address();
      if(address && typeof address!=="string") resolve(address.port);
      else reject(new AppError("conflict","无法核对本机端口"));
    });
  });
}

/** 同时占用两个回环端口进行检测，避免两次得到相同的随机端口。 */
export async function localPorts(api=0,consolePort=0){
  const first=createServer();
  const second=createServer();
  try {return {api:await listen(first,api),console:await listen(second,consolePort)};}
  finally {first.close();second.close();}
}
