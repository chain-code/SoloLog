import { randomUUID } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LIBRARIES } from "../../src/contract/libraries.ts";
import { settingsSchema } from "../../src/contract/settings.ts";
import { createPublication } from "../../src/publish/service.ts";
import { makeManifest } from "../../src/site/bundle.ts";
import { initFormat } from "../../src/vault/format.ts";
import { trackedChange } from "../../src/vault/identities.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { configureRepo, git } from "../gitHelpers.ts";
import { cleanupTempDirs, fakeHugoBin, makeVault, tempDir, writeFiles } from "../helpers.ts";
import { logText, runJob } from "../jobRun.ts";

afterEach(cleanupTempDirs);
const all = LIBRARIES.map(item => item.key);
const config = 'baseURL = "https://example.org/sub/"\n';
const article = "---\ntitle: 首篇\n---\n\n第一版\n";

async function fixture() {
  const root = await makeVault({ "docs/demo.md": article });
  const dataDir = await tempDir();
  const remote = await tempDir();
  const deploy = await tempDir();
  const hugo = await tempDir();
  await writeFiles(hugo, { "hugo.toml": config, "static/hidden": "不可复制" });
  git(remote,"init","--bare","-b","main");
  for (const folder of [root,deploy]) {
    git(folder,"init","-b","main");
    configureRepo(folder);
  }
  git(deploy,"remote","add","origin",remote);
  await initFormat(root,()=>{});
  const themePath = await tempDir();
  await writeFiles(themePath,{
    "hugo.toml": 'title = "SoloBase"', "themes/hextra/LICENSE": "", "themes/hextra/layouts/baseof.html": "",
    "themes/solobase/layouts/home.html": "", "themes/solobase/layouts/docs/single.html": "",
    "themes/solobase/assets/css/reading.css": "", "example.html":"<main>知识库 同源示例</main>",
    ...Object.fromEntries([...all.slice(1),"search"].map(key=>["content/"+key+"/_index.md","{}"])),
  });
  await writeFiles(themePath, { "manifest.json": JSON.stringify(await makeManifest(themePath,"1")) });
  const settings = settingsSchema.parse({ vaultPath:root, hugoProjectPath:hugo, deployRepoPath:deploy,
    buildCommand:'"'+await fakeHugoBin()+'"' });
  const binding = randomUUID();
  const publish = createPublication({dataDir,themePath,settings:()=>settings,
    access:(_,run)=>run(new WorkspaceFiles(root,()=>{}),"")});
  const review = () => publish.review({binding,selected:["docs"]});
  const start = (ticket:string, clean?:string[]) => publish.spec({binding,ticket,confirmed:true,clean});
  return { publish, binding, review, start, dataDir, root, remote, deploy, hugo, settings, themePath };
}

describe("PUB-02 整站核对和一次确认",{timeout:120000},()=>{
  it("已保存但未上传的正文通过五段交付，未选仍撤权，损坏的基线不自动接管",async()=>{
    const {publish, review, start, binding, remote, dataDir, root, hugo} = await fixture();
    expect(await publish.counts(binding)).toHaveLength(6);
    expect(await publish.example()).toContain("知识库 同源示例");
    const plan = await review();
    expect(plan.fullReview).toBe(false);
    expect(plan.items.some(item=>item.title==="首篇")).toBe(true);
    const spec = start(plan.ticket);
    expect(()=>start(plan.ticket)).toThrow();
    const job = await runJob("publish",spec.run);
    expect(job.status,job.message ?? "").toBe("success");
    expect(job.message).toContain("已推送，待核实");
    const log = logText(job).join("\n");
    expect(log).toContain("list all");
    expect(log).toContain("config");
    expect(git(remote,"show","main:docs/demo/index.html")).toContain("第一版");
    expect(await readdir(hugo)).toEqual(["hugo.toml","static"]);
    const next = () => publish.review({binding,selected:["skills"]});
    const edit = (body:string)=>trackedChange(new WorkspaceFiles(root,()=>{}),"demo.md",
      ()=>writeFiles(root,{"docs/demo.md":body}),()=>"demo.md");
    await edit(article.replace("第一版","第二版"));
    expect((await next()).reused.some(item=>item.title==="首篇")).toBe(true);
    await edit(article.replace("title:","draft: true\ntitle:"));
    const withdrawal = await next();
    expect(withdrawal.removed).toContain("docs/demo/index.html");
    expect(withdrawal.withdrawn.map(item=>item.route)).toContain("docs/demo");
    const withdrawn = await runJob("publish",start(withdrawal.ticket).run);
    expect(withdrawn.status,withdrawn.message ?? "").toBe("success");
    expect(git(remote,"ls-tree","-r","--name-only","main")).not.toContain("docs/demo");
    const dir = path.join(dataDir,"publication");
    const baseline = path.join(dir,(await readdir(dir))[0]);
    expect(await readFile(baseline,"utf8")).not.toContain("第二版");
    await writeFile(baseline,"{}");
    expect(await review()).toMatchObject({fullReview:true,ticket:""});
    await expect(publish.review({binding,selected:["docs"],fullReview:true})).rejects.toThrow(/全站/);
    expect((await publish.review({binding,selected:all,fullReview:true})).fullReview).toBe(false);
  });
  it("发布前重查来源和设置，重审后旧确认失效，阻止草稿",async()=>{
    const {publish,review,start,root,hugo,remote,settings,themePath} = await fixture();
    await expect(publish.review({binding:randomUUID(),selected:[]})).rejects.toThrow();
    const first = await review();
    const second = await review();
    expect(()=>start(first.ticket)).toThrow();
    await writeFiles(root,{"docs/demo.md":article+"改动"});
    expect((await runJob("publish",start(second.ticket).run)).status).toBe("failed");
    const approved = await review();
    await writeFiles(hugo,{"hugo.toml":config+"buildDrafts = true"});
    const job = await runJob("publish",start(approved.ticket).run);
    expect(job.message).toMatch(/草稿|私有/);
    expect(git(remote,"branch")).toBe("");
    await writeFiles(hugo,{"hugo.toml":config});
    settings.buildCommand += " --templateMetrics";
    await expect(review()).rejects.toThrow(/参数/);
    settings.buildCommand = settings.buildCommand.replace(" --templateMetrics","");
    const latest = await review();
    publish.reset();
    expect(()=>start(latest.ticket)).toThrow();
    await writeFiles(themePath,{"static/extra.js":"敏感"});
    await expect(review()).rejects.toThrow(/主题/);
  });
});
