import { statfs } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { AppError,conflict } from "../../contract/errors.ts";
import { HINDSIGHT_IMAGE,type MemoryDeploy,type MemoryHost } from "../../contract/memory.ts";
import { deployment,type Target } from "../domain/deploy.ts";
import { hindsight } from "./api.ts";
import { exportZip } from "./backup.ts";
import { available,waitReady,type Docker } from "./docker.ts";

const releases="https://github.com/hindsightai/hindsight/releases";
export async function latest(image:string) {
  const current=image.split("@")[0].match(/:(\d+\.\d+\.\d+)$/)?.[1];
  if(!current) conflict("无法确定当前正式版本，请先在 Docker 核对镜像");
  try {
    const response=await fetch("https://api.github.com/repos/hindsightai/hindsight/releases/latest",{signal:AbortSignal.timeout(12000),redirect:"error"});
    const tag=z.object({draft:z.literal(false),prerelease:z.literal(false),tag_name:z.string().regex(/^v?\d+\.\d+\.\d+$/)}).parse(await response.json()).tag_name;
    const version=tag.replace(/^v/,"");
    return {current,version,newer:version.localeCompare(current,"en",{numeric:true})>0,url:releases+"/tag/"+tag};
  } catch {
    throw new AppError("not_configured","未能核实官方最新稳定版，请检查网络后重试");
  }
}

async function sample(host:MemoryHost) {
  const api=hindsight(host.api);
  const banks=(await api.banks()).map(b=>b.id).sort();
  for(const bank of banks) {
    const row=(await api.list({instance:host.instance,bank,page:1,q:"",state:"all",time:"mentioned_at"})).items[0];
    if(row) return {banks,bank,id:row.id,text:row.text};
  }
  return {banks};
}

async function verify(current:MemoryHost,previous:Awaited<ReturnType<typeof sample>>){
  const api=hindsight(current.api);
  const ids=(await api.banks()).map(b=>b.id).sort();
  if(JSON.stringify(ids)!==JSON.stringify(previous.banks)) conflict("切换后库清单不一致");
  if(previous.bank && previous.id && (await api.get({bank:previous.bank,id:previous.id})).text!==previous.text) conflict("切换后记忆核对失败");
}

interface Upgrade {
  run:Docker;
  host:MemoryHost;
  plan:MemoryDeploy;
  model?:Target;
  version:string;
  directory:string;
  stage:(message:string)=>void;
  bind:(host:MemoryHost)=>Promise<void>;
}

async function prepare({run,host,version,directory,stage}:Pick<Upgrade,"run"|"host"|"version"|"directory"|"stage">){
  const release=await latest(host.image);
  if(!release.newer || release.version!==version) conflict("版本已变化，请重新检查更新");
  const space=await statfs(directory);
  if(space.bavail*space.bsize<1024*1024*100) conflict("本机备份空间不足");
  const target=HINDSIGHT_IMAGE+":"+version;
  stage("正在拉取官方镜像");
  await run(["pull",target]);
  const image=await run(["image","inspect","--format","{{index .RepoDigests 0}}",target]);
  const digest=image.split("@")[1];
  if(!/^sha256:[0-9a-f]{64}$/.test(digest)) conflict("无法锁定镜像版本");
  return {target,digest};
}

/** 仅重建由本应用创建的容器。迁移开始后，旧镜像只能用全新卷恢复。 */
export async function upgrade({run,host,plan,model,version,directory,stage,bind}:Upgrade) {
  const {target,digest}=await prepare({run,host,version,directory,stage});
  const token=randomUUID().slice(0,8);
  const file=path.join(directory,"before-"+version+"-"+token+".zip");
  stage("正在核验升级前的本机备份");
  const previous=await sample(host);
  await exportZip(run,host,file);
  await checkImage(run,host);
  await park(run,host,stage,token);
  let next="";
  try {
    next=await run(deployment(plan,target+"@"+digest,host.volume,model),model?.token);
    stage("正在核对服务、库清单和样本");
    const current=await waitReady(run,next);
    if(!current.image.endsWith("@"+digest)) conflict("镜像不匹配");
    await verify(current,previous);
    await bind(current);
  } catch {
    stage("正在用原镜像和新卷恢复");
    try {
      await recover({run,host,plan,model,bind},next,token,file,previous);
    } catch {
      throw new AppError("conflict","恢复未完成，请暂停助手并人工核对。已保留原卷和 "+file);
    }
    throw new AppError("conflict","升级失败，已用升级前的 ZIP 在新卷恢复并核验");
  }
}

async function park(run:Docker,host:MemoryHost,stage:Upgrade["stage"],token:string){
  const old=host.instance;
  const policy=host.automatic?"unless-stopped":"no";
  stage("正在切换容器");
  await run(["update","--restart=no",old]);
  try {
    await run(["stop","--time","60",old]);
    await run(["rename",old,host.name+"-before-"+token]);
  } catch {
    await run(["update","--restart="+policy,old]);
    await run(["start",old]);
    throw new AppError("conflict","尚未迁移，已重新启动原容器");
  }
}

async function recover({run,host,plan,model,bind}:Pick<Upgrade,"run"|"host"|"plan"|"model"|"bind">,
  next:string,token:string,file:string,previous:Awaited<ReturnType<typeof sample>>){
  if(next){
    await run(["update","--restart=no",next]);
    await run(["stop",next]);
    await run(["rename",next,host.name+"-failed-"+token]);
  }
  const volume=host.name+"-restore-"+token;
  await available(run,volume);
  const id=await run(deployment(plan,host.image,volume,model),model?.token);
  await waitReady(run,id);
  const copy="/tmp/restore-"+token+".zip";
  await run(["cp",file,id+":"+copy]);
  await run(["exec",id,"hindsight-admin","restore",copy,"--yes"]);
  await run(["exec",id,"rm","-f",copy]);
  await run(["restart",id]);
  const restored=await waitReady(run,id);
  await verify(restored,previous);
  await bind(restored);
}


export async function checkImage(run:Docker,host:MemoryHost){
  const original=await run(["container","inspect","--format","{{.Image}}",host.instance]);
  if(original!==await run(["image","inspect","--format","{{.Id}}",host.image])) conflict("原镜像标签已变更，请先核对部署配置");
  return original;
}

type Switch=Omit<Upgrade,"version">;

async function resume({run,host,stage}:Switch,next:string,previous:Awaited<ReturnType<typeof sample>>,file:string){
  stage("正在恢复原容器");
  try{
    if(next) await run(["rm","-f",next]);
    await run(["rename",host.instance,host.name]);
    await run(["update","--restart="+(host.automatic?"unless-stopped":"no"),host.instance]);
    await run(["start",host.instance]);
    await verify(await waitReady(run,host.instance),previous);
  }catch{
    conflict("恢复未完成，请暂停助手并核对原容器。已保留数据卷和 "+file);
  }
  conflict("切换未通过检查，已恢复原配置和容器");
}

/** 同镜像切换不迁移数据库。先创建再启动，启动失败时也能按 ID 清理候选容器。 */
export async function switchModel(options:Switch){
  const {run,host,plan,model,directory,stage,bind}=options;
  const token=randomUUID().slice(0,8);
  const file=path.join(directory,"before-model-"+token+".zip");
  stage("正在核验切换前的本机备份");
  const previous=await sample(host);
  await exportZip(run,host,file);
  const image=await checkImage(run,host);
  await park(run,host,stage,token);
  let next="";
  try{
    const args=deployment(plan,host.image,host.volume,model).slice(2);
    next=z.hash("sha256").parse(await run(["create","--pull","never",...args],model?.token));
    if(await run(["container","inspect","--format","{{.Image}}",next])!==image) conflict("镜像不匹配");
    stage("正在启动新模型并核对记忆库");
    await run(["start",next]);
    const current=await waitReady(run,next);
    if(current.volume!==host.volume || current.api!==host.api || current.console!==host.console) conflict("卷或端口已变更");
    await verify(current,previous);
    await bind(current);
  }catch{
    return resume(options,next,previous,file);
  }
  // 绑定已落盘。清理旧实例失败时禁止倒回，不能误删新实例或数据卷。
  return run(["rm",host.instance]).then(()=>({retired:true}),()=>({retired:false}));
}
