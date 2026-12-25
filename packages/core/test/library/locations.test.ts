import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { alignLocations, bookmarkIds, locationKey, packagePath, readablePath, storedPath } from "../../src/vault/locations.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, tempDir } from "../helpers.ts";

afterEach(cleanupTempDirs);
const id = randomUUID();
const tool = "tools/"+id;
const meta = ".solobase/"+tool+".json";
const mark = "bookmarks/"+id+".json";
const location = locationKey("bookmarks",id);
const json = (value:unknown)=>Buffer.from(JSON.stringify(value));
const data = json({folder:"开发",bookmark:{name:"org/name",title:"参考 手册"}});
const setup = async()=>new WorkspaceFiles(await tempDir(),()=>{});

it("RES-01 RES-07 兼容旧地址，整理标题为单个路径分量，目录不允许穿越",async()=>{
  const files=await setup();
  expect(await storedPath(files,"bookmarks",id)).toBe(mark);
  expect(await packagePath(files,tool)).toBe(tool);
  expect(await packagePath(files,"agents/"+id)).toBe("agents/"+id);
  expect(readablePath("bookmarks","开发","org/name")).toBe("bookmarks/开发/org-name.json");
  expect(readablePath("tools","示例/子目录"," 离线 工具 ")).toBe("tools/示例/子目录/离线-工具");
  expect(readablePath("bookmarks","",id)).toBe("bookmarks/_"+id+".json");
  expect(()=>readablePath("tools","../外部","名称")).toThrow();
  expect(()=>readablePath("tools","","...")).toThrow();
  await files.write(location,json({id,path:"tools/跨库",revision:"0".repeat(64)}));
  await expect(storedPath(files,"bookmarks",id)).rejects.toThrow(/当前库/);
});

it("RES-07 旧收藏可迁移，重复运行不改原件，删除同时去掉定位记录",async()=>{
  const files=await setup();
  const original=new Map([[mark,data]]);
  const after=new Map(original);
  await alignLocations(files,original,after);
  expect([...original.keys()]).toEqual([mark]);
  const path="bookmarks/开发/参考-手册.json";
  expect(after.get(path)).toEqual(data);
  for(const [key,bytes] of after) await files.write(key,bytes);
  expect(await storedPath(files,"bookmarks",id)).toBe(path);
  expect(await bookmarkIds(files)).toEqual([id]);
  const next=new Map(original);
  await alignLocations(files,original,next);
  expect(next).toEqual(original);
  expect(next).toEqual(after);
  const before=new Map([[mark,data]]);
  await alignLocations(files,before,new Map());
  expect(before).toEqual(after);
  await expect(alignLocations(files,new Map(),new Map([[mark,data]]))).rejects.toThrow(/占用/);
  await files.write(mark,data);
  await expect(bookmarkIds(files)).rejects.toThrow(/两份/);
});

it("RES-07 同一批次或已有文件整理后重名不覆盖",async()=>{
  const files=await setup();
  const first=json({folder:"",bookmark:{name:"org/demo"}});
  const second=json({folder:"",bookmark:{title:"org-demo"}});
  const key="bookmarks/"+randomUUID()+".json";
  await expect(alignLocations(files,new Map(),new Map([[mark,first],[key,second]]))).rejects.toThrow(/重复/);
  await files.write("bookmarks/org-demo.json",first);
  await expect(alignLocations(files,new Map(),new Map([[key,second]]))).rejects.toThrow(/已存在/);
  expect(await files.bytes("bookmarks/org-demo.json")).toEqual(first);
});

it("RES-01 工具包同步移动描述与附件，拒绝包中套包和缺少定义",async()=>{
  const files=await setup();
  const yaml=Buffer.from("title: 绘图");
  const raw=Buffer.from([1,2,3]);
  const desired=new Map([[meta,json({folder:"开发"})],[tool+"/tool.yaml",yaml],[tool+"/bin/app.exe",raw]]);
  const plan=new Map(desired);
  await alignLocations(files,new Map(),plan);
  expect(plan.get("tools/开发/绘图/bin/app.exe")).toEqual(raw);
  expect(plan.get("tools/开发/绘图/tool.yaml")).toEqual(yaml);
  await files.write("tools/开发/tool.yaml",yaml);
  await expect(alignLocations(files,new Map(),new Map(desired))).rejects.toThrow(/工具包/);
  await files.write("tools/开发/绘图/old",raw);
  await expect(alignLocations(files,new Map(),new Map(desired))).rejects.toThrow(/目录已存在/);
  desired.delete(tool+"/tool.yaml");
  await expect(alignLocations(files,new Map(),desired)).rejects.toThrow(/缺少/);
});

it("RES-01 重新打开工具用登记地址，同批次禁止包中套包",async()=>{
  const files=await setup();
  const indexed=locationKey("tools",id);
  await files.write(indexed,json({id,path:"tools/开发/图示",revision:"0".repeat(64)}));
  expect(await packagePath(files,tool)).toBe("tools/开发/图示");
  const previous=new Map([[meta,json({folder:"开发"})],[tool+"/tool.yaml",Buffer.from("title: 图示")],
    ["tools/开发/图示/tool.yaml",Buffer.from("title: 冲突")]]);
  await expect(alignLocations(files,previous,new Map())).rejects.toThrow("目标名称重复，请核对 tools/开发/图示/tool.yaml");
  const data=new Map<string,Buffer>();
  for (const folder of ["开发/图示","开发"]) {
    const name=randomUUID();
    data.set(".solobase/tools/"+name+".json",json({folder}));
    data.set("tools/"+name+"/tool.yaml",Buffer.from("title: 图示"));
  }
  for (const entries of [data,new Map([...data].reverse())]) {
    await expect(alignLocations(files,new Map(),entries)).rejects.toThrow(/工具包/);
  }
});
