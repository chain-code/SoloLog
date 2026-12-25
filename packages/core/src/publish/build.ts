import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { JobContext } from "../jobs/runner.ts";
import { siteInputs } from "../site/collection.ts";
import { checkOutput, publicPlan, type PublicPlan } from "../site/output.ts";
import { sha256Hex } from "../util/hash.ts";
import { isolated, themeRevision, type Identity } from "./identity.ts";
import { parsePages } from "./privateCheck.ts";
import type { PublicSnapshot } from "./snapshot.ts";

const safeConfig = z.object({
  baseurl:z.string(), publishdir:z.literal("public"), contentdir:z.literal("content"),
  builddrafts:z.literal(false).optional(), theme:z.tuple([z.literal("solobase"),z.literal("hextra")]),
  disablekinds:z.array(z.string()),
  security:z.object({
    http:z.object({urls:z.tuple([z.literal("^$")])}),
    exec:z.object({allow:z.tuple([z.literal("^$")])}),
  }),
});

export function verifyConfig(raw:string, base:string) {
  const result = safeConfig.safeParse(JSON.parse(raw));
  if (!result.success || result.data.baseurl!==base) throw new Error("实际 Hugo 配置与已审核的安全设置不符");
  const disabled = new Set(result.data.disablekinds.map(name=>name.toLowerCase()));
  for (const kind of ["taxonomy","term","rss","sitemap","robotstxt"]) {
    if (!disabled.has(kind)) throw new Error("未审核的输出类型 "+kind);
  }
}

export function verifyList(raw:string, base:string, plan:PublicPlan) {
  const pending = new Map(plan.pages);
  for (const page of parsePages(raw)) {
    const expected = pending.get(page.path);
    if (page.draft || !expected) throw new Error("页面未获公开许可或重复 "+page.path);
    const target = new URL(expected.replace(/index\.html$/,""),base);
    if (decodeURI(target.href)!==decodeURI(page.permalink)) throw new Error("实际页面地址不符 "+page.path);
    pending.delete(page.path);
  }
  if (pending.size) throw new Error("缺少公开页面 "+[...pending.keys()].join("、"));
}

async function put(root:string,name:string,bytes:string|Buffer) {
  const file = path.join(root,name);
  if (path.relative(root,file).startsWith("..") || path.isAbsolute(name)) throw new Error("非法公开路径 "+name);
  await mkdir(path.dirname(file),{recursive:true});
  await writeFile(file,bytes,{flag:"wx"});
}

async function assemble(root:string, build:Identity, record:PublicSnapshot) {
  await cp(build.themePath,root,{recursive:true});
  if ((await themeRevision(root)).digest!==build.theme.digest) throw new Error("离线包已变化，请重新检查");
  const config = path.join(root,"hugo.toml");
  await writeFile(config,"baseURL = "+JSON.stringify(build.base)+"\n"+await readFile(config,"utf8"));
  const inputs = siteInputs(record.batch);
  for (const [name,text] of Object.entries(inputs)) await put(path.join(root,"content"),name,text);
  for (const [name,data] of Object.entries(record.assets)) await put(path.join(root,"assets/public"),name,Buffer.from(data,"base64"));
  return publicPlan(inputs,record.assets,build.theme.files);
}

async function hosting(root:string, target:{root:string;files:Record<string,string>}, manifest:Record<string,string>) {
  for (const name of ["CNAME",".nojekyll"]) {
    if (!target.files[name]) continue;
    const bytes = await readFile(path.join(target.root,name));
    if (sha256Hex(bytes)!==target.files[name]) throw new Error("托管设置已变化 "+name);
    await put(root,name,bytes);
    manifest[name] = target.files[name];
  }
}

interface Approved {
  build: Identity;
  record: PublicSnapshot;
  forbidden: string[];
  target:{root:string;files:Record<string,string>};
}

export function buildSite<T>(job:JobContext, approved:Approved, deliver:(root:string, manifest:Record<string,string>)=>Promise<T>) {
  return isolated(async (cwd,env)=>{
    const {build, record, forbidden, target} = approved;
    const plan = await assemble(cwd,build,record);
    const run = (args:string[],quietStdout=true)=>job.run(build.program,args,{cwd,env,quietStdout});
    job.log("info",build.actual+" · SoloBase "+build.theme.version+" · Hextra "+build.theme.hextra);
    await run(build.args,false);
    job.stage("check");
    verifyList((await run(["list","all"])).stdout,build.base,plan);
    verifyConfig((await run(["config","--format","json"])).stdout,build.base);
    const output = path.join(cwd,"public");
    const manifest = await checkOutput(output,plan,build.base,forbidden);
    await hosting(output,target,manifest);
    const removed = Object.keys(target.files).filter(file=>!manifest[file]);
    for (const file of removed) job.log("info","将移除 "+file);
    job.log("success",`私有检查通过，${plan.pages.size} 页、${plan.aliases.size} 个别名，共 ${Object.keys(manifest).length} 个文件，移除 ${removed.length} 个`);
    job.checkCancelled();
    return deliver(output,manifest);
  });
}
