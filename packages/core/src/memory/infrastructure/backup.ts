import { randomUUID } from "node:crypto";
import { mkdir,rename,stat,unlink } from "node:fs/promises";
import path from "node:path";
import { conflict } from "../../contract/errors.ts";
import type { MemoryBackup,MemoryHost } from "../../contract/memory.ts";
import { sha256File } from "../../util/hash.ts";
import type { Docker } from "./docker.ts";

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
    if(!size || digest!==await sha256File(tmp)) conflict("ZIP 校验未通过，保留上次备份");
    await rename(tmp,file);
    return {file,digest,size,at:new Date().toISOString(),version:host.image};
  } finally {
    await unlink(tmp).catch(()=>{});
    await exec("rm","-f",remote).catch(()=>{});
  }
}
