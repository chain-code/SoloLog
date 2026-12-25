import { createHash,randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir,readFile,rename,stat,unlink } from "node:fs/promises";
import path from "node:path";
import { execa } from "execa";
import { z } from "zod";
import { AppError,conflict } from "../../contract/errors.ts";
import type { MemoryBackup,MemoryHost } from "../../contract/memory.ts";
import { repositoryId } from "../../contract/settings.ts";
import { sha256Hex } from "../../util/hash.ts";
import type { Docker } from "./docker.ts";

const filename="hindsight.zip";

async function checksum(file:string){
  const hash=createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** 原样复制官方完整 ZIP。临时文件与目标在同一文件系统，确认完整后才替换。 */
export async function exportZip(run:Docker,host:MemoryHost,file:string):Promise<MemoryBackup>{
  const tmp=file+"."+randomUUID()+".tmp";
  const remote="/tmp/solobase-"+randomUUID()+".zip";
  const exec=(...args:string[])=>run(["exec",host.instance,...args]);
  await mkdir(path.dirname(file),{recursive:true,mode:0o700});
  try {
    await exec("hindsight-admin","backup",remote);
    await exec("python3","-c","import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); sys.exit(0 if z.namelist() and z.testzip() is None else 1)",remote);
    const digest=(await exec("sha256sum",remote)).split(" ")[0];
    await run(["cp",host.instance+":"+remote,tmp]);
    const size=(await stat(tmp)).size;
    if(!size || digest!==await checksum(tmp)) conflict("ZIP 校验未通过，保留上次备份");
    await rename(tmp,file);
    return {file,digest,size,at:new Date().toISOString(),version:host.image};
  } finally {
    await unlink(tmp).catch(()=>{});
    await exec("rm","-f",remote).catch(()=>{});
  }
}

type Github=(endpoint:string,body?:unknown)=>Promise<unknown>;
function missing(error:unknown){
  return error instanceof Error && "stderr" in error && /HTTP 404|Git Repository is empty/i.test(String(error.stderr));
}
export const github:Github=async(endpoint,body)=>{
  try {
    const args=["api","--hostname","github.com",endpoint];
    if(body) args.push("--method","PUT","--input","-");
    const result=await execa("gh",args,{input:body?JSON.stringify(body):"",windowsHide:true,timeout:180000,env:{GH_PROMPT_DISABLED:"1"}});
    return JSON.parse(result.stdout);
  } catch(e){
    if(missing(e)) throw new AppError("not_found","请确认私有仓库存在且 GitHub CLI 有权访问");
    throw new AppError("not_configured","无法核对 GitHub，请检查 gh 登录、仓库权限与网络。备份已留在本机");
  }
};
const repository=z.object({private:z.literal(true),full_name:z.string(),default_branch:z.string(),size:z.number()});
const tree=z.object({sha:z.hash("sha1"),truncated:z.literal(false),tree:z.array(z.object({path:z.string(),sha:z.hash("sha1"),type:z.string()}))});
const empty="0".repeat(40);

async function preview(api:Github,repositories:string[],repo:string){
  const id="github.com/"+repo.toLowerCase();
  if(repositories.some(url=>repositoryId(url)===id)) conflict("记忆需要独立的私有仓库，不能使用资料仓或站点仓");
  const result=repository.safeParse(await api("repos/"+repo));
  if(!result.success || result.data.full_name.toLowerCase()!==repo.toLowerCase()) conflict("无法确认独立私有仓库，只保留本地 ZIP");
  const {default_branch:branch,size}=result.data;
  const raw=await repositoryTree(api,repo,branch,size);
  if(raw===null) return {head:empty,sha:"",branch};
  return remoteFile(raw,branch);
}

function remoteFile(raw:unknown,branch:string){
  const current=tree.parse(raw);
  const entry=current.tree.find(x=>x.path===filename);
  if(entry && entry.type!=="blob") conflict("远端同名路径不是文件");
  return {head:current.sha,sha:entry?.sha??"",branch};
}

async function repositoryTree(api:Github,repo:string,branch:string,size:number){
  try {return await api("repos/"+repo+"/git/trees/"+encodeURIComponent(branch));}
  catch(e) {
    if(size===0 && e instanceof AppError && e.code==="not_found") return null;
    throw e;
  }
}

export function privateGit(api:Github,repositories:string[]){
  const check=(repo:string)=>preview(api,repositories,repo);
  async function push(repo:string,head:string,backup:MemoryBackup){
    if(backup.size>100*1024*1024) conflict("文件超过 GitHub 单文件限制，备份已保留在本机");
    const data=await readFile(backup.file);
    if(sha256Hex(data)!==backup.digest) conflict("本地备份已变化，请重新核对");
    const sha=createHash("sha1").update("blob "+data.length+"\0").update(data).digest("hex");
    const target=await check(repo);
    if(target.sha===sha) return;
    if(head!==target.head) conflict("远端已有更改，请重新核对后再上传");
    await api("repos/"+repo+"/contents/"+filename,{
      branch:target.branch,sha:target.sha||undefined,content:data.toString("base64"),
      message:["Hindsight",backup.version,backup.at,"SHA256",backup.digest].join(" "),
    });
    if((await check(repo)).sha!==sha) conflict("尚未核实远端 ZIP，请重新核对");
  }
  return {preview:check,push};
}
