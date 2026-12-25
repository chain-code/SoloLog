import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { sha256Hex } from "../src/util/hash.ts";
import { hostInfo, dockerEngine, localPorts } from "../src/memory/infrastructure/docker.ts";
import { exportZip, privateGit } from "../src/memory/infrastructure/backup.ts";
import { HINDSIGHT_IMAGE } from "../src/contract/memory.ts";

const instance="1".repeat(64);
const binding = {HostIp:"127.0.0.1",HostPort:"8888"};
const inspect = {
  Id:instance, Name:"/example", Config:{Image:HINDSIGHT_IMAGE+":1.4.1"},
  State:{Running:true}, Mounts:[{Destination:"/home/hindsight/.pg0",Type:"volume",Name:"example-data"}],
  HostConfig:{RestartPolicy:{Name:"unless-stopped"},PortBindings:{"8888/tcp":[binding],"9999/tcp":[{...binding,HostPort:"9999"}]}},
};
const host=hostInfo(inspect)!;

it("MEM-08 只认指定官方镜像、回环端口与持久卷，不把其他容器当成当前实例",()=>{
  expect(host).toMatchObject({instance,name:"example",volume:"example-data",api:8888,console:9999,automatic:true});
  expect(hostInfo({...inspect,Config:{Image:"untrusted/hindsight"}})).toBeNull();
  expect(hostInfo({...inspect,Mounts:[]})).toBeNull();
  expect(hostInfo({...inspect,HostConfig:{...inspect.HostConfig,PortBindings:{"8888/tcp":[{...binding,HostIp:"0.0.0.0"}]}}})).toBeNull();
});

it("MEM-08 切到远程 Docker 上下文时禁止访问", async()=>{
  const run=vi.fn(async()=>"ssh://example.com");
  await expect(dockerEngine(run)).rejects.toThrow(/本机/);
  expect(run).toHaveBeenCalledTimes(1);
});

it("MEM-09 核验成功才覆盖同名包，失败保留上一次",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"hs-backup-"));
  const file=path.join(dir,"hindsight.zip");
  await writeFile(file,"old");
  const data=Buffer.from("PK\x03\x04sample");
  let digest="wrong";
  const run=async(args:string[])=>{
    if(args[0]==="cp") await writeFile(args.at(-1)!,data);
    if(args.includes("sha256sum")) return digest+"  file";
    return "";
  };
  await expect(exportZip(run,host,file)).rejects.toThrow();
  expect(await readFile(file,"utf8")).toBe("old");
  digest=sha256Hex(data);
  expect(await exportZip(run,host,file)).toMatchObject({file,digest,size:data.length});
  expect(await readFile(file)).toEqual(data);
});

it("MEM-09 仓库不独立或不是私有仓库时禁止上传",async()=>{
  const api=vi.fn(async()=>({private:false,full_name:"me/test"}));
  await expect(privateGit(api,["git@github.com:me/test.git"]).preview("me/test")).rejects.toThrow(/独立/);
  expect(api).not.toHaveBeenCalled();
  await expect(privateGit(api,[]).preview("me/test")).rejects.toThrow(/私有/);
  expect(api).toHaveBeenCalledTimes(1);
});

it("MEM-09 只提交原始 ZIP 到同名路径，核实远端，冲突不写，重复重试不重复提交",async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),"hs-git-"));
  const file=path.join(dir,"hindsight.zip");
  const bytes=Buffer.from("PK example");
  const digest=sha256Hex(bytes);
  await writeFile(file,bytes);
  const backup={file,digest,size:bytes.length,version:"1.4.1",at:"2026-12-23"};
  const repo="me/private";
  const head="1".repeat(40);
  let sha="2".repeat(40);
  const commits:unknown[]=[];
  const git=privateGit(async(url,body)=>{
    if(url==="repos/"+repo) return {private:true,full_name:repo,default_branch:"main",size:1};
    if(url.endsWith("/git/trees/main")) return {sha:head,truncated:false,tree:[{path:"hindsight.zip",type:"blob",sha}]};
    expect(url).toBe("repos/me/private/contents/hindsight.zip");
    commits.push(body);
    sha=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
  },[]);
  await expect(git.push(repo,"0".repeat(40),backup)).rejects.toThrow(/远端/);
  expect(commits).toHaveLength(0);
  await git.push(repo,head,backup);
  await git.push(repo,head,backup);
  expect(commits).toHaveLength(1);
  expect(commits[0]).toMatchObject({content:bytes.toString("base64"),sha:"2".repeat(40),branch:"main"});
  await writeFile(file,"changed");
  await expect(git.push(repo,head,backup)).rejects.toThrow(/本地备份/);
});

it("MEM-08 占用的端口提示更换，可取两个不同的本机空闲端口",async()=>{
  const pair=await localPorts();
  expect(pair.api).not.toBe(pair.console);
  const listener=createServer();
  await new Promise<void>(resolve=>listener.listen(pair.api,"127.0.0.1",resolve));
  try {await expect(localPorts(pair.api,pair.console)).rejects.toThrow(/端口/);}
  finally {listener.close();}
});
