import { createServer } from "node:net";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect,it,vi } from "vitest";
import { sha256Hex } from "../src/util/hash.ts";
import { hostInfo, dockerEngine, localPorts } from "../src/memory/infrastructure/docker.ts";
import { exportZip } from "../src/memory/infrastructure/backup.ts";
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
  digest=sha256Hex(Buffer.alloc(0));
  await expect(exportZip(async args=>{
    if(args[0]==="cp"){await writeFile(args.at(-1)!,"");return "";}
    return run(args);
  },host,file)).rejects.toThrow(/校验/);
  expect(await readFile(file,"utf8")).toBe("old");
  digest=sha256Hex(data);
  expect(await exportZip(run,host,file)).toMatchObject({file,digest,size:data.length});
  expect(await readFile(file)).toEqual(data);
});

it("MEM-08 占用的端口提示更换，可取两个不同的本机空闲端口",async()=>{
  const pair=await localPorts();
  expect(pair.api).not.toBe(pair.console);
  const listener=createServer();
  await new Promise<void>(resolve=>listener.listen(pair.api,"127.0.0.1",resolve));
  try {await expect(localPorts(pair.api,pair.console)).rejects.toThrow(/端口/);}
  finally {listener.close();}
});
