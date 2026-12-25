import { promises as fs } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCore } from "../../src/context.ts";
import { initFormat } from "../../src/vault/format.ts";
import { commandInputs } from "../../src/contract/commands.ts";
import { defaultSettings, repositoryId } from "../../src/contract/settings.ts";
import { inspectRepo } from "../../src/git/git.ts";
import { silentLogger } from "../../src/logger.ts";
import { buildArgs, checkSite } from "../../src/publish/deploy.ts";
import { checkConnections, cloneTarget } from "../../src/settings/vaultCheck.ts";
import { git, makeRepoPair } from "../gitHelpers.ts";
import { cleanupTempDirs, makeVault, tempDir, writeFiles } from "../helpers.ts";

vi.mock("../../src/site/bundle.ts", () => ({
  SITE_VERSIONS: { hugo: "v0.172.4+withdeploy", hextra: "v0.13.0" },
  async verifyTheme(dir: string) {
    if (dir !== "bundle") throw new Error("缺少主题清单");
    return { version: "1.1.0", hextra: "v0.13.0", hugo: "v0.172.4+withdeploy" };
  },
}));

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupTempDirs();
});

const vaultUrl = "https://example.invalid/team/wiki.git";
const deployRepoUrl = "git@example.invalid:team/site.git";
const files = { "_index.md": "首页", "docs/a.md": "A" };

async function setup(themePath = "bundle") {
  return createCore({ mode: "test", dataDir: await tempDir("data"), logger: silentLogger, themePath });
}

async function checkout(url: string) {
  const { work } = await makeRepoPair(files);
  git(work, "remote", "set-url", "origin", url);
  return work;
}

describe("CFG-01 资料仓库", () => {
  it("CFG-01 远端地址只在比较仓库身份时归一化，不能把不同路径认成同仓", () => {
    const key = "example.invalid/team/wiki";
    for (const value of [vaultUrl, "git@example.invalid:Team/wiki", "ssh://git@example.invalid:22/team/wiki.git/"]) {
      expect(repositoryId(value)).toBe(key);
    }
    for (const value of ["ssh://", "ssh://-proxy@x/wiki", "https://x", "https://x:bad/p", "git@h:../", "https://x/%20", "https://x/y z"]) {
      expect(repositoryId(value)).toBe(null);
    }
    expect(repositoryId(deployRepoUrl)).toBe("example.invalid/team/site");
  });

  it("CFG-01 检查和克隆均不允许以空路径、父库或当前文库的子目录代替独立仓库", async () => {
    const local = { ...defaultSettings(), vaultPath: await makeVault() };
    const folder = await tempDir();
    await expect(cloneTarget({ vaultPath: "", vaultUrl }, local)).rejects.toThrow(/空目录/);
    await expect(cloneTarget({ vaultPath: folder, vaultUrl: "" }, local)).rejects.toThrow(/地址/);
    await expect(cloneTarget({ vaultPath: path.join(local.vaultPath, "docs"), vaultUrl }, local)).rejects.toThrow(/当前资料仓库/);
    await expect(cloneTarget({ vaultPath: "docs", vaultUrl }, local)).rejects.toThrow(/完整/);
    expect(await cloneTarget({ vaultPath: folder, vaultUrl }, local)).toEqual({ dir: await fs.realpath(folder), url: vaultUrl });
    await expect(checkConnections({ vaultPath: "" }, local, inspectRepo)).rejects.toThrow(/没有设置/);
    await expect(checkConnections({ vaultPath: folder }, local, inspectRepo)).rejects.toThrow(/docs/);
    await expect(checkConnections({ vaultUrl }, local, inspectRepo)).rejects.toThrow(/git/);
  });

  it("CFG-01 检查已有 Git 目录时，空地址允许离线但不能把上级仓库的子目录当成 Git 根", async () => {
    const core = await setup();
    const vaultPath = await checkout(vaultUrl);
    const child = path.join(vaultPath, "child");
    await writeFiles(child, files);
    await expect(core.settings.checkVault({ vaultPath: child, vaultUrl: "" })).rejects.toThrow(/根目录/);
    git(vaultPath, "switch", "--detach");
    await expect(core.settings.checkVault({ vaultPath, vaultUrl: "" })).rejects.toThrow(/分支/);
  });

  it("CFG-01 以分支指定的推送目标为准，多地址不能静默选第一项", async () => {
    const dir = await tempDir();
    const inspect = () => inspectRepo(dir, "资料仓库", "vaultPath");
    await expect(inspect()).rejects.toThrow(/git/);
    expect((await inspectRepo(dir, "资料仓库", "vaultPath", false)).branch).toBe("");
    git(dir, "init", "-q", "--initial-branch=main");
    git(dir, "remote", "add", "private", vaultUrl);
    expect(await inspect()).toEqual({ branch: "main", fetch: vaultUrl, push: vaultUrl });
    git(dir, "config", "branch.main.remote", "");
    expect((await inspect()).fetch).toBe("");
    git(dir, "remote", "add", "public", deployRepoUrl);
    git(dir, "config", "branch.main.remote", "private");
    git(dir, "config", "remote.pushDefault", "public");
    expect((await inspect()).push).toBe(deployRepoUrl);
    git(dir, "config", "branch.main.pushRemote", "private");
    expect((await inspect()).push).toBe(vaultUrl);
    git(dir, "config", "--add", "remote.private.pushurl", vaultUrl);
    git(dir, "config", "--add", "remote.private.pushurl", deployRepoUrl);
    expect((await inspect()).push).toBe("");
    vi.stubEnv("PATH", await tempDir());
    expect((await inspectRepo(dir, "资料仓库", "vaultPath", false)).branch).toBe("");
  });

  it.each(["http://x/y", "file:///tmp/x", "https://secret@x/y", "https://x/a?token=secret", "ssh://u:p@x/y", "-oProxyCommand=x", "git@-x:y"])(
    "拒绝可能带凭据或选项的地址 %s", async (url) => {
      const core = await setup();
      const input = { vaultPath: await tempDir(), vaultUrl: url };
      expect(commandInputs["settings.clone"].safeParse(input).success).toBe(false);
      await expect(core.settings.clone(input)).rejects.toThrow(/HTTPS/);
    },
  );

  it("检查不改当前绑定，保存复核真实根、分支和实际推送地址，失败不改远端", async () => {
    const dataDir = await tempDir("data");
    const core = await createCore({ mode: "test", dataDir, logger: silentLogger });
    const vaultPath = await checkout(vaultUrl);
    const input = { vaultPath, vaultUrl };
    const local = await makeVault();
    await core.settings.save({ vaultPath: local });
    expect(await core.settings.checkVault(input)).toMatchObject({ branch: "main" });
    expect((await core.settings.view()).settings.vaultPath).toBe(await fs.realpath(local));
    await writeFiles(vaultPath, { "nested/_index.md": "", "nested/docs/file.md": "" });
    await expect(core.settings.save({ ...input, vaultPath: path.join(vaultPath, "nested") })).rejects.toThrow(/根目录/);
    await expect(core.settings.save({ ...input, vaultUrl: deployRepoUrl })).rejects.toThrow(/地址/);
    expect(git(vaultPath, "remote", "get-url", "origin").trim()).toBe(vaultUrl);
    await core.settings.save(input);
    const reopened = await createCore({ mode: "test", dataDir });
    expect((await reopened.settings.view()).settings).toMatchObject({ vaultUrl, vaultBranch: "main" });
    git(vaultPath, "remote", "set-url", "--push", "origin", deployRepoUrl);
    await expect(reopened.settings.save(input)).rejects.toThrow(/推送地址/);
    git(vaultPath, "remote", "set-url", "--push", "origin", vaultUrl);
    git(vaultPath, "switch", "-c", "other");
    await expect(reopened.settings.save(input)).rejects.toThrow(/分支/);
    expect((await reopened.settings.view()).settings.vaultBranch).toBe("main");
    expect((await reopened.vault.readDoc("a.md")).body).toBe("A");
  });

  it("只克隆到空目录，未保存前仍使用原库；克隆只走临时裸仓库", async () => {
    const core = await setup();
    const { remote } = await makeRepoPair(files);
    vi.stubEnv("GIT_ALLOW_PROTOCOL", "file");
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "url." + remote.replaceAll("\\", "/") + ".insteadOf");
    vi.stubEnv("GIT_CONFIG_VALUE_0", vaultUrl);
    const vaultPath = await tempDir();
    const input = { vaultPath, vaultUrl };
    expect(await core.settings.clone(input)).toMatchObject({ branch: "main" });
    expect((await core.settings.view()).settings.vaultPath).toBe("");
    await expect(core.settings.clone(input)).rejects.toThrow(/空目录/);
    expect(await fs.readFile(path.join(vaultPath, "docs", "a.md"), "utf8")).toBe("A");
  });
});

describe("CFG-03 站点发布", () => {
  it("CFG-01 CFG-03 Hugo 工程和资料仓库可同目录或互为上下级", async () => {
    const core = await setup();
    const project = await tempDir();
    const vaultPath = path.join(project, "content");
    const nested = path.join(vaultPath, "site");
    await fs.mkdir(vaultPath);
    await core.settings.save({ hugoProjectPath: project });
    expect(await cloneTarget({ vaultPath, vaultUrl }, (await core.settings.view()).settings))
      .toEqual({ dir: await fs.realpath(vaultPath), url: vaultUrl });
    await writeFiles(vaultPath, { ...files, "site/hugo.toml": "" });
    for (const hugoProjectPath of [project, vaultPath, nested]) {
      const { settings } = await core.settings.save({ vaultPath, hugoProjectPath });
      expect(settings.vaultPath).toBe(await fs.realpath(vaultPath));
      expect(settings.hugoProjectPath).toBe(await fs.realpath(hugoProjectPath));
    }
  });

  it("CFG-03 Hugo 工程下只允许用根下的 public 部署，不能与资料仓库重叠", async () => {
    const hugoProjectPath = await fs.realpath(await tempDir());
    const deployRepoPath = path.join(hugoProjectPath, "public");
    await fs.mkdir(deployRepoPath);
    const current = { ...defaultSettings(), hugoProjectPath };
    const inspect = async () => ({ branch: "main", fetch: deployRepoUrl, push: deployRepoUrl });
    const check = (dir: string) => checkConnections({ deployRepoPath: dir, deployRepoUrl }, current, inspect);
    await expect(check(deployRepoPath)).resolves.toMatchObject({ deployBranch: "main" });
    await expect(check(hugoProjectPath)).rejects.toThrow(/重叠/);
    await expect(check(path.dirname(hugoProjectPath))).rejects.toThrow(/重叠/);
    const other = path.join(hugoProjectPath, "themes", "public");
    await fs.mkdir(other, { recursive: true });
    await expect(check(other)).rejects.toThrow(/重叠/);
    await expect(checkConnections({ deployRepoPath }, { ...current, vaultPath: hugoProjectPath }, inspect)).rejects.toThrow(/重叠/);
    const alias = path.join(await tempDir(), "public");
    await fs.symlink(other, alias, "junction");
    await expect(check(alias)).rejects.toThrow(/重叠/);
  });

  it("CFG-03 即使旧库未填写地址，也不允许把它的实际推送目标绑定为部署仓库", async () => {
    const core = await setup();
    const vaultPath = await checkout(vaultUrl);
    const deployRepoPath = await checkout(vaultUrl);
    await expect(core.settings.save({ vaultPath, vaultUrl: "", deployRepoPath, deployRepoUrl: vaultUrl })).rejects.toThrow(/同一/);
    await expect(core.settings.save({ vaultPath, vaultUrl: "", deployRepoPath, deployRepoUrl: "" })).rejects.toThrow(/同一/);
  });

  it("CFG-03 配置复验按提交字段保留原绑定，复核当前分支、单独的推送地址和部署目录", async () => {
    const vaultPath = await fs.realpath(await makeVault());
    const deployRepoPath = await fs.realpath(await tempDir());
    const source = { branch: "main", fetch: vaultUrl, push: vaultUrl };
    const target = { branch: "pages", fetch: vaultUrl, push: deployRepoUrl };
    const inspect = async (dir: string) => dir === vaultPath ? source : target;
    const patch = { vaultPath, vaultUrl, deployRepoPath, deployRepoUrl };
    const stored = await checkConnections(patch, defaultSettings(), inspect);
    expect(stored).toEqual({ ...patch, vaultBranch: "main", deployBranch: "pages" });
    const current = { ...defaultSettings(), ...stored };
    expect(await checkConnections({ vaultUrl }, current, inspect)).toEqual({ vaultPath, vaultUrl, vaultBranch: "main" });
    expect(await checkConnections({ deployRepoUrl }, current, inspect)).toEqual({ deployRepoPath, deployRepoUrl, deployBranch: "pages" });
    await expect(checkConnections({ deployRepoPath: "" }, current, inspect)).rejects.toThrow(/部署仓库目录/);
    expect(await checkConnections({ deployRepoPath: "", deployRepoUrl: "" }, current, inspect))
      .toEqual({ deployRepoPath: "", deployRepoUrl: "", deployBranch: "" });
    await expect(checkConnections({ deployRepoPath: vaultPath }, current, inspect)).rejects.toThrow(/重叠/);
    await expect(checkConnections({ hugoProjectPath: deployRepoPath }, current, inspect)).rejects.toThrow(/重叠/);
    await expect(checkConnections({ deployRepoUrl: "ssh://git@example.invalid/team/wiki" }, current, inspect)).rejects.toThrow(/同一/);
    source.fetch = "";
    await expect(checkConnections({ vaultPath }, current, inspect)).rejects.toThrow(/远端地址/);
    source.fetch = vaultUrl;
    target.push = "";
    await expect(checkConnections({ deployRepoPath }, current, inspect)).rejects.toThrow(/部署仓库的推送地址/);
    target.push = deployRepoUrl;
    target.branch = "dev";
    await expect(checkConnections({ deployRepoUrl }, current, inspect)).rejects.toThrow(/部署仓库当前分支 dev 与已绑定的 pages/);
    source.branch = "other";
    await expect(checkConnections({ vaultUrl }, current, inspect)).rejects.toThrow(/资料仓库当前分支 other 与已绑定的 main/);
    // 换到另一个检出目录时重新绑定实际分支，不沿用原目录的分支。
    const other = await fs.realpath(await makeVault());
    expect(await checkConnections({ vaultPath: other }, current, async () => source)).toMatchObject({ vaultBranch: "other" });
    expect(await checkConnections({ deployRepoPath: other }, current, inspect)).toMatchObject({ deployBranch: "dev" });
  });

  it("CFG-03 配置复验独立目录和旧库实际远端，本地文库可无 Git 配置", async () => {
    const vaultPath = await fs.realpath(await makeVault());
    const deployRepoPath = await tempDir();
    const patch = { deployRepoPath, deployRepoUrl };
    const current = { ...defaultSettings(), vaultPath };
    const fallback = async (dir: string, _label: string, _field: string, required = true) => {
      if (dir === vaultPath) {
        if (required) throw new Error("仅本地文库");
        return { branch: "", fetch: "", push: "" };
      }
      if (!dir) throw new Error("缺少目录");
      return { branch: "pages", fetch: "", push: deployRepoUrl };
    };
    expect(await checkConnections(patch, current, fallback)).toMatchObject({ deployBranch: "pages" });
    // 未绑定远端时允许先保存普通目录，有地址时必须是 Git 根目录。
    expect(await checkConnections({ deployRepoPath }, current, inspectRepo)).toMatchObject({ deployBranch: "" });
    await expect(checkConnections(patch, current, inspectRepo)).rejects.toThrow(/不是 git 仓库/);
    const same = async (dir: string) => ({ branch: "main", fetch: "", push: dir === vaultPath ? "git@example.invalid:team/site" : "https://example.invalid/team/site.git" });
    await expect(checkConnections({ deployRepoPath }, current, same)).rejects.toThrow(/同一/);
    expect(await checkConnections(patch, defaultSettings(), fallback)).toMatchObject({ deployBranch: "pages" });
    await expect(checkConnections(patch, current, async () => ({ branch: "main", fetch: "", push: deployRepoUrl }))).rejects.toThrow(/同一/);
    await expect(checkConnections({ deployRepoPath: path.join(vaultPath, "docs") }, current, fallback)).rejects.toThrow(/重叠/);
    await expect(checkConnections({ deployRepoPath: path.dirname(vaultPath) }, current, fallback)).rejects.toThrow(/重叠/);
    // 空目录设置不解析成进程工作目录。
    expect(await checkConnections({ deployRepoPath: process.cwd() }, defaultSettings(), fallback)).toMatchObject({ deployRepoUrl: "" });
  });

  it("CFG-03 无配置和版本输出时说明目标版本与实际缺口，不尝试默认 Hugo", async () => {
    const buildCommand = '"' + path.join(await tempDir(), "hugo") + '"';
    const missing = await checkSite({ buildCommand, deployRoot: "", hugoRoot: "" }, "missing", "");
    expect(missing.ok).toBe(false);
    for (const text of ["含 Hugo 配置", "部署仓库地址", "未找到命令", "v0.172.4+withdeploy", "缺少主题清单"]) {
      expect(missing.message).toContain(text);
    }
    expect(buildArgs("hugo")).toEqual(["hugo"]);
    expect(buildArgs("hugo --minify")).toEqual(["hugo", "--minify"]);
    for (const command of ["hugo --config=other", "hugo -tsomewhere", "hugo -s ../", "hugo deploy", "other --minify"]) {
      expect(() => buildArgs(command)).toThrow(/Hugo/);
    }
  });
  it("CFG-03 拒绝部署目录重叠、同一远端的不同协议、草稿和越过构建的命令", async () => {
    const core = await setup();
    const vaultPath = await checkout(vaultUrl);
    await core.settings.save({ vaultPath, vaultUrl });
    const link = path.join(await tempDir(), "alias");
    await fs.symlink(path.join(vaultPath, "docs"), link, "junction");
    await expect(core.settings.save({ deployRepoPath: link })).rejects.toThrow(/重叠/);
    await expect(core.settings.save({ deployRepoPath: vaultPath })).rejects.toThrow(/重叠/);
    await expect(core.settings.save({ deployRepoUrl: "git@example.invalid:team/wiki" })).rejects.toThrow(/同一/);
    for (const buildCommand of ["", "hugo -vD", "hugo --buildDrafts=true", "hugo deploy", "hugo -d ../site", "hugo --theme other", "other"]) {
      await expect(core.settings.save({ buildCommand })).rejects.toMatchObject({ details: { field: "buildCommand" } });
    }
    expect((await core.settings.view()).settings).toMatchObject({ buildCommand: "hugo", deployRepoUrl: "", deployRepoPath: "", hugoProjectPath: "" });
  });

  it("PUB-02 CFG-03 检查受管站点配置时即提示草稿风险和无法隔离的命令",async()=>{
    const core = await setup();
    const vaultPath = await makeVault();
    await initFormat(vaultPath,()=>{});
    const hugoProjectPath = await tempDir();
    const input = {vaultPath,vaultUrl:"",hugoProjectPath,deployRepoPath:"",deployRepoUrl:"",buildCommand:"hugo"};
    await writeFiles(hugoProjectPath,{"hugo.toml":"buildDrafts = true"});
    await expect(core.settings.checkSite(input)).rejects.toThrow(/草稿/);
    await expect(core.settings.checkSite({...input,buildCommand:"hugo --gc"})).rejects.toThrow(/参数/);
  });

  it("只查版本和部署目标，显示变体、主题与缺口，不保存或构建", async () => {
    const core = await setup();
    const deployRepoPath = await checkout(deployRepoUrl);
    const hugoProjectPath = await tempDir();
    const hugo = path.join(await tempDir(), process.platform === "win32" ? "hugo.cmd" : "hugo");
    const fake = path.resolve(import.meta.dirname, "../fixtures/fake-hugo.mjs");
    await fs.writeFile(hugo, process.platform === "win32"
      ? '@"' + process.execPath + '" "' + fake + '" %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "' + fake + '" "$@"\n', { mode: 0o755 });
    vi.stubEnv("FAKE_HUGO_DEST", deployRepoPath);
    await writeFiles(hugoProjectPath, { "hugo.toml": "title = '测试'" });
    const input = { vaultPath: await makeVault(), vaultUrl: "", deployRepoPath, deployRepoUrl, hugoProjectPath, buildCommand: '"' + hugo + '" --minify' };
    vi.stubEnv("FAKE_HUGO_VERSION", "hugo v0.172.4-b72aa5+extended+withdeploy windows/amd64 BuildDate=2026");
    const checked = await core.settings.checkSite(input);
    expect(checked.ok).toBe(true);
    for (const text of [hugo, "v0.172.4-b72aa5+extended+withdeploy", "1.1.0", "v0.13.0", "main"]) {
      expect(checked.message).toContain(text);
    }
    expect((await core.settings.view()).settings.deployRepoPath).toBe("");
    expect(git(deployRepoPath, "status", "--porcelain")).toBe("");
    const relative = path.relative(hugoProjectPath, hugo);
    const inspect = () => checkSite({ buildCommand: `"${relative}"`, hugoRoot: hugoProjectPath, deployRoot: deployRepoPath }, "bundle", "main");
    for (const output of ["hugo v0.172.4+extended", "hugo v0.173.0+withdeploy", "hugo v0.172.4", "未知构建"]) {
      vi.stubEnv("FAKE_HUGO_VERSION", output);
      const result = await inspect();
      expect(result.ok).toBe(false);
      expect(result.message).toContain(output);
      expect(result.message).toContain("\n需要 Hugo v0.172.4+withdeploy");
    }
    vi.stubEnv("FAKE_HUGO_VERSION", "hugo v0.172.4+withdeploy");
    await fs.unlink(path.join(hugoProjectPath, "hugo.toml"));
    expect((await inspect()).ok).toBe(false);
    await fs.mkdir(path.join(hugoProjectPath, "config"));
    expect((await inspect()).ok).toBe(true);
    git(deployRepoPath, "remote", "set-url", "--push", "origin", vaultUrl);
    await expect(core.settings.save(input)).rejects.toThrow(/推送地址/);
  });
});
