import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile,unlink } from "node:fs/promises";
import { execa } from "execa";
import { z } from "zod";
import { AppError,conflict } from "../contract/errors.ts";
import type { CommandArgs } from "../contract/commands.ts";
import { memoryInputs,type MemoryProgress,type MemoryHost,type MemoryDeploy,type MemoryBackup,type MemoryBackupInfo } from "../contract/memory.ts";
import { isErrno,writeFileAtomic } from "../util/fsx.ts";
import type { SecretCipher } from "../settings/secrets.ts";
import { modelProfiles,modelTarget,profilesFor,publicModels,selectProfile,type Profiles } from "./application/profiles.ts";
import { listModels,probeModel } from "./infrastructure/models.ts";
import { deployment } from "./domain/deploy.ts";
import { hindsight } from "./infrastructure/api.ts";
import { exportZip } from "./infrastructure/backup.ts";
import { available,discover,docker,dockerEngine,inspect,localPorts,waitReady,type Docker } from "./infrastructure/docker.ts";
import { checkImage,latest,switchModel,upgrade } from "./infrastructure/upgrade.ts";

export interface BackupWrite {
  binding:string;
  expected:string|null;
  source:MemoryBackup;
}

interface Host {
  dataDir:string;
  cipher?:SecretCipher;
  projects:{
    list():Promise<{id:string;root:string}[]>;
    project(id:string):Promise<{root:string}>;
  };
  backupStorage(request?:BackupWrite):Promise<MemoryBackupInfo>;
  emit(event:MemoryProgress):void;
}

const connection=z.object({instance:z.hash("sha256"),plan:memoryInputs["memory.deploy"].optional(),profiles:modelProfiles.optional()});
const receipt=z.object({file:z.string(),digest:z.hash("sha256"),size:z.number(),at:z.string(),version:z.string()});

async function load<T>(file:string,schema:z.ZodType<T>){
  try {
    return schema.parse(JSON.parse(await readFile(file,"utf8")));
  } catch(e){
    if(isErrno(e,"ENOENT")) return null;
    throw new AppError("conflict","本机记忆配置异常，请核对后再试");
  }
}
async function gitProject(root:string){
  const result=await execa("git",["-C",root,"rev-parse","--path-format=absolute","--git-common-dir"],{windowsHide:true,timeout:5000}).catch(()=>null);
  return result?path.basename(path.dirname(result.stdout)):"";
}
async function projectBank(projects:Host["projects"],projectId:string){
  const {root}=await projects.project(projectId);
  const name=await gitProject(root);
  if(!name) conflict("无法确定 Git 项目，请核对插件里的记忆库映射");
  const others=(await projects.list()).filter(p=>p.id!==projectId);
  if(others.some(p=>path.basename(p.root).toLowerCase()===name.toLowerCase())) conflict("存在同名项目，请核对 Hindsight 的 mapPathToBank");
  return "coding-agent::"+name;
}

function unavailable(e:unknown){
  if(e instanceof AppError && e.code==="command_not_found") return "missing";
  return e instanceof AppError && e.code==="conflict"?"unsupported":"unavailable";
}
async function readiness(item:MemoryHost){
  if(!item.running) return "stopped";
  return await hindsight(item.api).ready()?"ready":"offline";
}

export function createMemory(host:Host){return new MemoryService(host);}

class MemoryService {
  private readonly host:Host;
  private readonly dir:string;
  private readonly settings:string;
  private readonly receiptFile:string;
  private tested?:{ticket:string;instance:string;expires:number;profiles:Profiles};
  private readonly history:string[]=[];
  private progress:MemoryProgress={busy:false,stage:""};
  private current:Promise<unknown>|undefined;

  constructor(host:Host){
    this.host=host;
    this.dir=path.join(host.dataDir,"hindsight");
    this.settings=path.join(this.dir,"binding.json");
    this.receiptFile=path.join(this.dir,"backup.json");
  }
  private binding(){return load(this.settings,connection.nullable());}
  private store(item:MemoryHost,plan?:MemoryDeploy,profiles?:Profiles){
    return writeFileAtomic(this.settings,JSON.stringify({instance:item.instance,plan,profiles}));
  }
  private stage(message:string,busy=true){
    this.progress={busy,stage:message};
    this.history.unshift(new Date().toLocaleTimeString()+"  "+message);
    this.history.splice(20);
    this.host.emit(this.progress);
  }
  private exclusive<T>(message:string,task:()=>Promise<T>){
    if(this.current) throw new AppError("busy","正在处理上一次记忆操作，请稍候");
    if(message) this.stage(message);
    const work=task().then(result=>{
      if(message) this.stage("操作完成",false);
      return result;
    },(error:unknown)=>{
      if(message) this.stage("操作未完成",false);
      if(error instanceof AppError) throw error;
      throw new AppError("internal","记忆操作未完成，请检查本机服务与存储空间");
    }).finally(()=>{this.current=undefined;});
    this.current=work;
    return work;
  }

  private async connected(instance:string){
    const config=await this.binding();
    if(!config || instance!==config.instance) conflict("已更换记忆服务，请刷新");
    return config;
  }
  private async active(instance:string,run:Docker){
    const config=await this.connected(instance);
    const item=await inspect(run,instance);
    if(!item.running) conflict("请先启动已绑定的容器");
    return {item,plan:config.plan,profiles:config.profiles};
  }
  private async managed(instance:string){
    const run=await dockerEngine();
    const {item,plan,profiles}=await this.active(instance,run);
    if(!plan) conflict("仅可切换引导部署的记忆模型");
    if(item.name!==plan.name || item.api!==plan.api || item.console!==plan.console) conflict("容器或端口已变更，请核对原配置");
    return {run,item,plan:{...plan,automatic:item.automatic},profiles:profilesFor(plan,profiles)};
  }
  private async service(key:{instance:string;projectId?:string;bank?:string}){
    const {item}=await this.active(key.instance,await dockerEngine());
    const expected=key.projectId?await projectBank(this.host.projects,key.projectId):"";
    if(expected && key.bank && key.bank!==expected) conflict("记忆库与本机项目不匹配");
    return {api:hindsight(item.api),expected};
  }
  private async snapshot(){
    const config=await this.binding();
    return {instance:config?.instance??"",managed:!!config?.plan,progress:this.progress,history:this.history,
      models:config?.plan?publicModels(profilesFor(config.plan,config.profiles)):null,
      state:"unbound",host:null as MemoryHost|null,choices:[] as MemoryHost[]};
  }
  private async readStatus(scan=false) {
    const result=await this.snapshot();
    if(!scan && !result.instance) return result;
    try {
      const run=await dockerEngine();
      if(!result.instance) return {...result,choices:await discover(run)};
      const item=await inspect(run,result.instance);
      result.host=item;
      result.state=await readiness(item);
    } catch(e) {
      result.state=unavailable(e);
    }
    return result;
  }
  private async fresh(){
    if(await this.binding()) conflict("已绑定容器，请先核对原实例");
    return dockerEngine();
  }
  private async control(input:CommandArgs<"memory.manage">){
    const {instance,action}=input;
    const config=await this.connected(instance);
    if(action==="unbind") return writeFileAtomic(this.settings,"null");
    const run=await dockerEngine();
    await inspect(run,instance);
    if(action==="auto" || action==="manual"){
      const automatic=action==="auto";
      await run(["update","--restart="+(automatic?"unless-stopped":"no"),instance]);
      const item=await inspect(run,instance);
      return this.store(item,config.plan && {...config.plan,automatic},config.profiles);
    }
    await run([action,instance]);
    if(action!=="stop") await waitReady(run,instance);
  }
  async backupInfo(){
    const view=await this.host.backupStorage();
    const {backup}=view;
    if(!backup) return view;
    const last=await load(this.receiptFile,receipt).catch(()=>null);
    if(last?.file===backup.file && last.digest===backup.digest) {
      backup.version=last.version;
      backup.at=last.at;
    }
    return view;
  }

  status(){return this.readStatus();}
  inspect(){return this.readStatus(true);}

  async banks(input:CommandArgs<"memory.banks">){
    const {api,expected}=await this.service(input);
    const rows=await api.banks();
    return {expected,rows:expected?rows.filter(b=>b.id===expected):rows};
  }
  async list(input:CommandArgs<"memory.list">){return (await this.service(input)).api.list(input);}
  async detail(input:CommandArgs<"memory.detail">){return (await this.service(input)).api.detail(input);}
  save=(input:CommandArgs<"memory.save">)=>this.exclusive("",async()=>(await this.service(input)).api.save(input));
  desktop=()=>this.exclusive("正在启动 Docker Desktop",async()=>{
    await docker(["desktop","start","--timeout","120"]);
    await (await dockerEngine())(["info","--format","{{.ServerVersion}}"]);
  });
  ports(){return localPorts();}
  command=(plan:MemoryDeploy)=>["docker",...deployment(plan)].join(" ");
  deploy=(plan:MemoryDeploy)=>this.exclusive("正在部署 Hindsight",async()=>{
    const run=await this.fresh();
    await localPorts(plan.api,plan.console);
    await available(run,plan.name+"-data");
    const id=await run(deployment(plan));
    this.stage("正在等待 Hindsight 就绪");
    const item=await waitReady(run,id);
    await this.store(item,plan);
  });
  bind=({instance}:CommandArgs<"memory.bind">)=>this.exclusive("正在核对容器和服务",async()=>{
    const run=await this.fresh();
    const item=await inspect(run,instance);
    if(!item.running) await run(["start",instance]);
    const ready=await waitReady(run,instance);
    await hindsight(ready.api).banks();
    await this.store(ready);
  });
  manage=(input:CommandArgs<"memory.manage">)=>this.exclusive("正在更新容器状态",()=>this.control(input));
  models=(input:CommandArgs<"memory.models">)=>this.exclusive("正在获取文本模型",async()=>{
    const {profiles}=await this.managed(input.instance);
    return listModels(modelTarget(input,profiles,this.host.cipher));
  });
  testModel=(input:CommandArgs<"memory.testModel">)=>this.exclusive("正在验证结构化输出",async()=>{
    this.tested=undefined;
    const {run,item,profiles}=await this.managed(input.instance);
    const target=modelTarget(input,profiles,this.host.cipher);
    const selection=selectProfile(input,profiles,target,input.id??randomUUID(),this.host.cipher);
    const image=await checkImage(run,item);
    await probeModel(run,image,target,input.model,message=>this.stage(message));
    const ticket=randomUUID();
    this.tested={ticket,instance:input.instance,profiles:selection,expires:Date.now()+600000};
    return {ticket};
  });
  applyModel=({instance,ticket}:CommandArgs<"memory.applyModel">)=>this.exclusive("正在检查切换条件",async()=>{
    const tested=this.tested;
    this.tested=undefined;
    if(!tested || tested.ticket!==ticket || tested.instance!==instance || Date.now()>=tested.expires) conflict("请重新测试模型连接");
    const {run,item,plan}=await this.managed(instance);
    const profiles=tested.profiles;
    const {id,url,model}=profiles[0];
    const next={...plan,model};
    return switchModel({run,host:item,plan:next,model:modelTarget({instance,id,url},profiles,this.host.cipher),
      directory:this.dir,stage:message=>this.stage(message),bind:host=>this.store(host,next,profiles)});
  });
  async check(){
    const statusNow=await this.readStatus();
    if(!statusNow.host) conflict("请先连接 Hindsight");
    return latest(statusNow.host.image);
  }
  upgrade=({instance,version}:CommandArgs<"memory.upgrade">)=>this.exclusive("正在检查升级条件",async()=>{
    const run=await dockerEngine();
    const {item,plan,profiles}=await this.active(instance,run);
    if(!plan) conflict("请按原部署配置升级自行管理的容器");
    const current=profiles?.[0];
    const model=current?modelTarget({instance,id:current.id,url:current.url},profiles!,this.host.cipher):undefined;
    await upgrade({run,host:item,plan,model,version,directory:this.dir,stage:(message)=>this.stage(message),bind:next=>this.store(next,plan,profiles)});
  });
  backup=({instance,binding,expected}:CommandArgs<"memory.backup">)=>this.exclusive("正在生成并核验完整 ZIP",async()=>{
    const run=await dockerEngine();
    const {item}=await this.active(instance,run);
    // 容器导出期间不占用资料仓锁，未核验的临时文件不进入 Git 工作区。
    const temp=path.join(this.dir,randomUUID()+".zip");
    try {
      const source=await exportZip(run,item,temp);
      this.stage("正在写入资料仓库");
      const view=await this.host.backupStorage({binding,expected,source});
      await writeFileAtomic(this.receiptFile,JSON.stringify(view.backup)).catch(()=>{});
      return view;
    } finally {
      await unlink(temp).catch(()=>{});
    }
  });
  async close(){await this.current?.catch(()=>{});}
}
