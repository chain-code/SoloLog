import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parse as toml } from "smol-toml";
import { parse as yaml } from "yaml";
import type { Settings } from "../contract/settings.ts";
import { commandNotFound, resolveProgram, runStreaming } from "../jobs/process.ts";
import { verifyTheme } from "../site/bundle.ts";
import { sha256Hex } from "../util/hash.ts";
import { inspectFormat } from "../vault/format.ts";
import { buildArgs, compatibleHugo } from "./deploy.ts";

export async function isolated<T>(run:(root:string,env:NodeJS.ProcessEnv)=>Promise<T>) {
  const root = await mkdtemp(path.join(os.tmpdir(),"solobase-site-"));
  const {PATH,SystemRoot,ComSpec,PATHEXT} = process.env;
  const env = {PATH,SystemRoot,ComSpec,PATHEXT,HOME:root,USERPROFILE:root,TMP:root,TEMP:root,TMPDIR:root,
    HUGO_CACHEDIR:path.join(root,"cache"),HUGO_MODULE_PROXY:"off",GOPROXY:"off"};
  try {
    return await run(root,env);
  } finally {
    await rm(root,{recursive:true,maxRetries:3});
  }
}

async function configFile(root:string) {
  if (!root) throw new Error("请选择 Hugo 工程");
  const names = await readdir(root);
  const entries = names.filter(name=>/^(?:hugo|config)\.(?:toml|json|ya?ml)$/i.test(name));
  const dir = path.join(root,"config");
  if (names.includes("config")) {
    if (!(await lstat(dir)).isDirectory()) throw new Error("配置目录不能使用链接");
    for (const name of await readdir(dir,{recursive:true})) {
      if (/\.(?:toml|json|ya?ml)$/i.test(name)) entries.push(path.join("config",name));
    }
  }
  if (entries.length!==1) throw new Error("请核对 Hugo 工程，需要唯一的站点配置，不能叠加未知环境配置");
  const file = path.join(root,entries[0]);
  if (!(await lstat(file)).isFile()) throw new Error("站点配置不能使用链接");
  return file;
}

function baseAddress(value:unknown) {
  if (typeof value!=="string" || !/^https?:\/\//i.test(value)) throw new Error("请在 Hugo 工程填写完整的 baseURL");
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash) throw new Error("baseURL 不能包含凭据、参数或片段");
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

function checkDrafts(value:unknown) {
  if (!value || typeof value!=="object") return;
  for (const [key,item] of Object.entries(value)) {
    if (key.toLowerCase()==="builddrafts" && item!==false) throw new Error("站点配置会构建草稿，请关闭 buildDrafts");
    checkDrafts(item);
  }
}

/** 只导入显式站点地址，不运行旧工程的模块、挂载、命令或模板。 */
export async function configuration(root:string) {
  const file = await configFile(root);
  const raw = await readFile(file,"utf8");
  const suffix = path.extname(file).toLowerCase();
  const config = suffix===".toml" ? toml(raw) : suffix===".json" ? JSON.parse(raw) : yaml(raw);
  checkDrafts(config);
  const entry = Object.entries(config).find(([key])=>key.toLowerCase()==="baseurl");
  return {base:baseAddress(entry?.[1]),revision:sha256Hex(JSON.stringify([file,raw]))};
}

async function binary(program:string,version:string) {
  const hash = createHash("sha256");
  for await (const part of createReadStream(program)) hash.update(part);
  const actual = await isolated(async (cwd,env) => {
    const result = await runStreaming(program,["version"],{cwd,env,signal:AbortSignal.timeout(10000)});
    return result.exitCode ? "" : result.stdout.trim().split(/\r?\n/)[0];
  });
  if (!compatibleHugo(actual,version)) throw new Error("需要 Hugo "+version);
  return {actual,hash:hash.digest("hex")};
}

export async function themeRevision(root:string) {
  const info = await verifyTheme(root);
  const manifest = await readFile(path.join(root,"manifest.json"));
  const files:Record<string,string> = JSON.parse(manifest.toString()).files;
  return {...info,files,digest:sha256Hex(manifest)};
}

function isolatedCommand(command:string) {
  const [name,...flags] = buildArgs(command);
  if (flags.some(flag=>flag!=="--minify")) throw new Error("请核对构建命令，只支持可隔离的 --minify 参数");
  return {name,flags};
}

export async function checkManagedSite(vault:string|undefined,root:string|undefined,command:string) {
  if (!vault || !(await inspectFormat(vault)).sourceId) return;
  isolatedCommand(command);
  if (root) await configuration(root);
}

export async function identity(settings:Settings, themePath:string) {
  const {name,flags} = isolatedCommand(settings.buildCommand);
  const program = await resolveProgram(name,undefined,settings.hugoProjectPath);
  if (!program) throw commandNotFound(name);
  const config = await configuration(settings.hugoProjectPath);
  const theme = await themeRevision(themePath);
  const executable = await binary(program,theme.hugo);
  const args = [...flags,"--noBuildLock","--printPathWarnings","--panicOnWarning"];
  const revision = sha256Hex(JSON.stringify([program,args,config,theme,executable,settings.buildCommand]));
  return {themePath,theme,program,args,revision,actual:executable.actual,base:config.base};
}

export type Identity = Awaited<ReturnType<typeof identity>>;
