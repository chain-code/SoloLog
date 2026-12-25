import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { settingsSchema } from "../../src/contract/settings.ts";
import type { JobContext } from "../../src/jobs/runner.ts";
import * as processTools from "../../src/jobs/process.ts";
import { makeManifest } from "../../src/site/bundle.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { buildSite, verifyConfig, verifyList } from "../../src/publish/build.ts";
import { checkManagedSite, configuration, identity, isolated } from "../../src/publish/identity.ts";
import { publicPlan } from "../../src/site/output.ts";
import { cleanupTempDirs, fakeHugoBin, tempDir, writeFiles } from "../helpers.ts";

afterEach(cleanupTempDirs);
const base = "https://example.org/sub/";
const settings = {
  baseurl:base,theme:["solobase","hextra"],publishdir:"public",contentdir:"content",
  disablekinds:["taxonomy","term","RSS","sitemap","robotsTXT"],security:{exec:{allow:["^$"]},http:{urls:["^$"]}},
};

it("PUB-02 按实际配置检查草稿、网络、命令、主题及全部输出类型",()=>{
  const verify = (patch:object)=>verifyConfig(JSON.stringify({...settings,...patch}),base);
  verify({builddrafts:false});
  expect(()=>verify({disablekinds:[]})).toThrow("未审核的输出类型 taxonomy");
  for (const change of [{baseurl:"https://example.org/"},{theme:["book"]},{publishdir:".."},
    {disablekinds:["term"]},{security:{}},{builddrafts:true}]) expect(()=>verify(change)).toThrow();
});

it("PUB-02 逐个匹配 Hugo CSV 与申请的地址及输入，拒绝多行、缺页和草稿",()=>{
  const plan = publicPlan({"_index.md":"{}","docs/_index.md":"{}","docs/中文.md":"{}"},{});
  const header = "path,permalink,draft\n";
  const rows = Array.from(plan.pages,([key,file])=>[key,new URL(file.slice(0,-10),base).href,false].join(","));
  const all = header+rows.join("\n");
  verifyList(all,base,plan);
  expect(()=>verifyList(header,base,plan)).toThrow(/缺少公开页面 content/);
  expect(()=>verifyList(all.replace(",false",",true"),base,plan)).toThrow(/重复 content/);
  expect(()=>verifyList(all.replace(base,base+"other/"),base,plan)).toThrow(/实际页面地址不符 content/);
  for (const wrong of [header,all+"\n"+rows[0],all.replace(",false",",true"),all.replace(base,base+"moved/")]) {
    expect(()=>verifyList(wrong,base,plan)).toThrow();
  }
});

it("PUB-02 不引入旧挂载、静态文件、环境覆盖和草稿，基址支持独立配置",async()=>{
  const root = await tempDir();
  async function read(name:string,body:string) {
    const dir = await tempDir();
    await writeFiles(dir,{[name]:body});
    return configuration(dir);
  }
  for (const name of ["config.json","config/_default/hugo.json"]) {
    expect((await read(name,JSON.stringify({baseURL:base.slice(0,-1)}))).base).toBe(base);
  }
  expect((await read("hugo.yaml","baseURL: "+base)).base).toBe(base);
  for (const baseURL of ["","file:///local","https://a@example.org/","https://:b@example.org/","https://example.org/?a=1","https://example.org/#a"]) {
    await expect(read("hugo.json",JSON.stringify({baseURL}))).rejects.toThrow(/baseURL/);
  }
  await expect(read("hugo.toml",'[languages.zh]\nbuildDrafts = true')).rejects.toThrow(/草稿/);
  await expect(configuration(root)).rejects.toThrow();
  await checkManagedSite("",root,"hugo --gc");
  await checkManagedSite(root,root,"hugo --gc");
  await writeFiles(root,{".solobase/format.json":JSON.stringify({version:1,sourceId:"45259191-586b-4002-881e-adb115958fee"})});
  await expect(checkManagedSite(root,root,"hugo --gc")).rejects.toThrow(/参数/);
  await expect(read("config.toml","")).rejects.toThrow(/baseURL/);
  await writeFiles(root,{"config.toml":"", "hugo.toml":""});
  await expect(configuration(root)).rejects.toThrow();
  const dir = await isolated(async (cwd,env)=>{
    expect(env.HUGO_BUILDDRAFTS).toBeUndefined();
    expect(env.GOPROXY).toBe("off");
    expect(await readdir(cwd)).toEqual([]);
    await writeFiles(cwd,{"cache/file":"cache"});
    return cwd;
  });
  await expect(readdir(dir)).rejects.toThrow();
});

async function sandbox() {
  const theme = await tempDir();
  const hugo = await tempDir();
  await writeFiles(hugo,{"hugo.toml":'baseURL = "'+base+'"'});
  await writeFiles(theme,{
    "hugo.toml":"# 内置主题","themes/hextra/LICENSE":"","themes/hextra/layouts/baseof.html":"",
    "themes/solobase/layouts/home.html":"","themes/solobase/layouts/docs/single.html":"",
    "themes/solobase/assets/css/reading.css":"",
  });
  await writeFiles(theme,{"manifest.json":JSON.stringify(await makeManifest(theme,"1.0"))});
  const config = settingsSchema.parse({hugoProjectPath:hugo,buildCommand:'"'+await fakeHugoBin()+'" --minify'});
  return {theme,config};
}

it("PUB-02 锁定离线包和实际程序，不执行额外参数或其它版本",async()=>{
  const {config,theme} = await sandbox();
  const version = vi.spyOn(processTools,"runStreaming");
  try {
    version.mockResolvedValue({exitCode:0,stdout:"hugo v0.172.4+withdeploy\nignored",stderr:""});
    const info = await identity(config,theme);
    expect(info.actual).toBe("hugo v0.172.4+withdeploy");
    expect(info.args[0]).toBe("--minify");
    version.mockResolvedValue({exitCode:0,stdout:"hugo v0.172.4",stderr:""});
    await expect(identity(config,theme)).rejects.toThrow("需要 Hugo v0.172.4+withdeploy");
    await expect(identity({...config,buildCommand:config.buildCommand+" --debug"},theme)).rejects.toThrow(/参数/);
    await expect(identity({...config,buildCommand:'"'+path.join(theme,"hugo")+'"'},theme)).rejects.toThrow(/hugo/i);
  } finally {
    version.mockRestore();
  }
});

it("PUB-02 只交付经过检查的同一临时产物，保留已核实的托管设置",async()=>{
  const {config,theme} = await sandbox();
  const version = vi.spyOn(processTools,"runStreaming").mockResolvedValue({exitCode:0,stdout:"hugo v0.172.4+withdeploy",stderr:""});
  const build = await identity(config,theme).finally(()=>version.mockRestore());
  const root = await tempDir();
  await writeFiles(root,{CNAME:"example.org"});
  const target = {root,files:{CNAME:sha256Hex("example.org"),"docs/old/index.html":"old"}};
  const record = {digest:"",assets:{},batch:{articles:[{route:"",section:true,title:"首页",body:""}],
    skills:[],resources:[],aliases:[],links:[]}};
  const approved = {target,record,build,forbidden:[]};
  const log:string[] = [];
  const plan = publicPlan({"_index.md":"{}"},{});
  const job = {
    stage:vi.fn(),checkCancelled:vi.fn(),log:(_level:string,msg:string)=>log.push(msg),
    run:async (_program:string,args:string[],{cwd,quietStdout}:{cwd:string;quietStdout:boolean})=>{
      if (args[0]==="list") {
        expect(quietStdout).toBe(true);
        const rows = Array.from(plan.pages,([key,file])=>key+","+base+file.slice(0,-10)+",false");
        return {stdout:"path,permalink,draft\n"+rows.join("\n")};
      }
      if (args[0]==="config") return {stdout:JSON.stringify(settings)};
      expect(quietStdout).toBe(false);
      expect(await readFile(path.join(cwd,"hugo.toml"),"utf8")).toBe('baseURL = "'+base+'"\n# 内置主题');
      const pages = Object.fromEntries(Array.from(plan.pages.values(),file=>["public/"+file,
        '<link rel="canonical" href="'+base+file.slice(0,-10)+'">']));
      await writeFiles(cwd,{...pages,"public/404.html":"404",["public/search."+sha256Hex("[]")+".json"]:"[]"});
    },
  } as unknown as JobContext;
  await buildSite(job,approved,async (dir,manifest)=>{
    expect(await readFile(path.join(dir,"CNAME"),"utf8")).toBe("example.org");
    expect(manifest.CNAME).toBe(target.files.CNAME);
    expect(manifest["docs/old/index.html"]).toBeUndefined();
  });
  expect(log[0]).toBe("hugo v0.172.4+withdeploy · SoloBase 1.0 · Hextra v0.13.0");
  expect(log).toContain("将移除 docs/old/index.html");
  await writeFiles(root,{CNAME:"changed"});
  await expect(buildSite(job,approved,vi.fn())).rejects.toThrow("托管设置已变化 CNAME");
  const assets = {"../bad":"abc"};
  await expect(buildSite(job,{...approved,record:{...record,assets}},vi.fn())).rejects.toThrow("非法公开路径 ../bad");
  build.theme.digest = "";
  await expect(buildSite(job,approved,vi.fn())).rejects.toThrow("离线包已变化");
});
