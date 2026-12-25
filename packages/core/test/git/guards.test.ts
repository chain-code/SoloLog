import { createHash } from "node:crypto";
import { link, symlink } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsSchema } from "../../src/contract/settings.ts";
import { readTree, uploadTree } from "../../src/git/objects.ts";
import { changeDiff } from "../../src/upload/changes.ts";
import { uploadChecked } from "../../src/upload/managed.ts";
import { approve, blockedReview, reviewUpload, targetOf } from "../../src/upload/review.ts";
import { WorkspaceFiles } from "../../src/vault/workspace.ts";
import { cleanupTempDirs, makeVault, writeFiles } from "../helpers.ts";
import { runJob } from "../jobRun.ts";

// 真实裸仓覆盖完整 Git 执行。此处记录 Git 输出并在步骤间改变上游，稳定复现断联和分支切换。
const transport = vi.hoisted(() => ({
  raw: vi.fn<(args: string[]) => string>(), run: vi.fn<(args: string[], options?: unknown) => { stdout: string; exitCode: number }>(),
  diff: vi.fn(), base: vi.fn(),
  status: vi.fn(), lookup: vi.fn(), conflict: vi.fn(), staged: vi.fn(),
}));
vi.mock("../../src/git/git.ts", () => ({
  gitQuery: () => ({
    raw: transport.raw, revparse: transport.base, getConfig: () => ({ value: null }), binaryCatFile: transport.lookup,
    status: transport.status, diff: transport.diff,
  }),
  runGit: (_: unknown, _repo: string, args: string[], options?: unknown) => transport.run(args, options),
  conflictFiles: transport.conflict, requireGitRepo: async () => {}, hasStagedChanges: transport.staged,
  conflictStages: () => new Set([2, 3]),
  mergeInProgress: () => false, unpushedCommits: () => 1,
}));

const remote = "https://example.org/team/source.git";
const destination = "refs/heads/review";
const branch = ["*", "main", "current", "upstream", destination, "upstream"].join("\0");
const message = "已保存";
const oid = createHash("sha1").update("blob 9\0" + message).digest("hex");
const settings = settingsSchema.parse({ vaultPath: "repo", vaultBranch: "main", vaultUrl: remote });
let files: WorkspaceFiles;
let trace: Record<string, string>;
let pushed = false;
const review = () => reviewUpload(files, settings);
const exercise = async () => {
  const { view } = await review();
  return runJob("upload", job => uploadChecked(job, files, settings, { token: view.token, access: "private" }));
};

beforeEach(async () => {
  const root = await makeVault({ "_index.md": message });
  settings.vaultPath = root;
  files = new WorkspaceFiles(root, () => {});
  trace = {
    "for-each-ref": branch, "remote": remote, "ls-files": `100644 ${oid} 0\t_index.md\0`,
    "ls-tree": `100644 blob ${oid}\t_index.md\0`, "rev-list": "current\n", show: `commit:更新\0\n:100644 100644 old ${oid} M\0_index.md\0`,
  };
  transport.raw.mockImplementation(args => trace[args[0]]);
  transport.base.mockImplementation(args => args[0] === "--show-toplevel" ? root : "base");
  transport.diff.mockReturnValue("修改");
  transport.status.mockReturnValue({ files: [], ahead: 1 });
  transport.conflict.mockReturnValue([]);
  transport.staged.mockReturnValue(false);
  transport.lookup.mockReturnValue(Buffer.from("旧内容"));
  pushed = false;
  transport.run.mockImplementation(([name]) => {
    if (name === "push") pushed = true;
    return { stdout: (pushed ? "current" : "base") + "\t" + destination + "\n", exitCode: 0 };
  });
});

afterEach(async () => {
  vi.resetAllMocks();
  await cleanupTempDirs();
});

it("UP-01 精确补推已审提交且只写指定远端及一个目标分支", async () => {
  const job = await exercise();
  expect(job, job.message ?? "").toMatchObject({ status: "success", skipped: ["add", "commit"] });
  expect(transport.run.mock.calls.map(([args]) => args[0])).toEqual(["fetch", "merge", "ls-remote", "push", "ls-remote"]);
  expect(transport.run.mock.calls[3][0].slice(-2)).toEqual(["upstream", "current:" + destination]);
  expect(transport.run.mock.calls.slice(1).map(([, options]) => options)).toEqual([
    { allowFailure: true, killable: false }, { allowFailure: true }, { allowFailure: true }, { allowFailure: true },
  ]);
  expect(transport.raw).toHaveBeenCalledWith(["rev-list", "--reverse", "base..current"]);
  expect(transport.raw).toHaveBeenCalledWith(["for-each-ref", expect.stringMatching(/^--format=%\(HEAD\)/), "refs/heads/"]);
});

it("UP-01 首次上传仅暂存已审相对路径，命令提交信息保持原格式", async () => {
  const staged = trace["ls-files"];
  const tree = trace["ls-tree"];
  trace["ls-files"] = "";
  trace["ls-tree"] = "";
  trace["rev-list"] = "";
  transport.status.mockReturnValue({ files: [{ index: "?", working_dir: "?", path: "_index.md" }] });
  const normal = transport.run.getMockImplementation()!;
  transport.run.mockImplementation(args => {
    if (args[0] === "add") {
      trace["ls-files"] = staged;
      transport.staged.mockReturnValue(true);
    }
    if (args[0] === "commit") {
      trace["ls-tree"] = tree;
      trace["rev-list"] = "current";
      transport.status.mockReturnValue({ files: [] });
    }
    return normal(args);
  });
  const job = await exercise();
  expect(job, job.message ?? "").toMatchObject({ status: "success", skipped: [] });
  expect(transport.lookup).not.toHaveBeenCalled();
  expect(transport.run.mock.calls[0][0]).toEqual(["add", "--", ":(literal)_index.md"]);
  expect(transport.run.mock.calls[1][0]).toEqual(["commit", "-m", expect.stringMatching(/^docs: update /)]);
  expect(transport.run.mock.calls.slice(0, 2).map(([, options]) => options)).toEqual([{ killable: false }, { killable: false }]);
});

it("UP-01 分离头、错误远端、错误分支、独立推送地址与多重地址不能发放许可", async () => {
  for (const address of ["", remote + "\n" + remote, "https://user:fake@example.org/a"]) {
    trace.remote = address;
    await expect(targetOf({ ...settings, vaultUrl: "" })).rejects.toThrow("凭据");
  }
  trace.remote = "git://example.org/a";
  await expect(targetOf({ ...settings, vaultUrl: "" })).rejects.toThrow("实际地址");
  trace.remote = remote;
  await expect(targetOf({ ...settings, deployRepoUrl: remote + "x" })).resolves.toMatchObject({ remote });
  await expect(targetOf({ ...settings, deployRepoUrl: remote })).rejects.toThrow("同一远端");
  await expect(targetOf({ ...settings, vaultUrl: remote + "x" })).rejects.toThrow("地址");
  await expect(targetOf({ ...settings, vaultBranch: "另一个" })).rejects.toThrow("分支");
  for (const value of ["", branch.replace(destination, ""), branch.replaceAll("upstream", ""), branch.replaceAll("upstream", "-option"), branch + "other"]) {
    trace["for-each-ref"] = value;
    await expect(targetOf(settings)).rejects.toThrow();
  }
});

it("UP-01 已暂存、改名和冲突记录区分显示，Git 列出的临时文件也要核对", async () => {
  await writeFiles(files.root,{"docs/.tmp.sololog-tmp":"未忽略"});
  transport.status.mockReturnValue({ files: [
    { index: "R", working_dir: " ", path: "docs/b.md", from: "docs/旧.md" },
    { index: "U", working_dir: "U", path: "docs/c.md" },
    { index: "A", working_dir: "A", path: "docs/e.md" },
    { index: "?", working_dir: "?", path: "docs/.tmp.sololog-tmp" },
    { index: " ", working_dir: "D", path: "docs/d.md" },
  ] });
  const { view } = await review();
  expect(view.entries).toEqual([
    { scope:"worktree",kind:"added",path:"docs/.tmp.sololog-tmp" },
    { scope: "index", kind: "renamed", path: "docs/b.md", from: "docs/旧.md" },
    { scope: "worktree", kind: "conflicted", path: "docs/c.md" },
    { scope: "worktree", kind: "deleted", path: "docs/d.md" },
    { scope: "worktree", kind: "conflicted", path: "docs/e.md" },
  ]);
  expect(view.problems).toEqual([]);
  const blocked = await blockedReview(files.root, new Error("token=secret-value"));
  expect(blocked.token).toBe("");
  expect(blocked.problems.join()).not.toContain("secret-value");
});

it("UP-01 公开源仓允许工作区、暂存和待推历史的私有文章，不依赖标签前缀",async()=>{
  const name="docs/旧 提交/note.md";
  await writeFiles(files.root,{[name]:"---\ndraft: true\n---\n工作区"});
  trace["ls-files"]+="100644 staged 0\t"+name+"\0";
  trace.show="commit:更新\0:100644 100644 prev committed M\0"+name+"\0";
  transport.lookup.mockImplementation(args=>Buffer.from("---\n{draft: true}\n---\n"+args[1]));
  transport.status.mockReturnValue({files:[{index:"A",working_dir:"M",path:name}]});
  const inspect=async()=> (await review()).view;
  const view=await inspect();
  expect(view.problems).toEqual([]);
  expect(view.sensitive).toEqual([]);
  expect(transport.lookup).toHaveBeenCalledWith(["blob","staged"]);
  expect(transport.lookup).toHaveBeenCalledWith(["blob","committed"]);
  expect(()=>approve(view,{access:"public",token:view.token})).not.toThrow();
  transport.lookup.mockImplementation(args=>Buffer.from("---\ndraft: true\n---\n"+(args[1]==="staged"?'{"private":true}':"password=fixture_only")));
  const changed=await inspect();
  expect(changed.sensitive).toContain("暂存区 "+name);
  expect(changed.credentials).toContain("current "+name);
});

it("UP-01 待推凭据、私有历史、无归属脚本和子模块均可定位", async () => {
  trace.show = "commit:password=fixture_only\0:100644 100644 prev old M\0docs/b.md\0:000000 100644 0 id A\0skills/x/scripts/run.sh\0:000000 160000 0 submodule A\0external/project\0";
  transport.lookup.mockReturnValue(Buffer.from("---\ndraft: true\n---\n"));
  const { view } = await review();
  expect(view.credentials).toContain("提交说明 current");
  expect(transport.lookup).not.toHaveBeenCalledWith(["blob", "submodule"]);
  expect(view.problems).toEqual([]);
  expect(view.sensitive).toContain("current skills/x/scripts/run.sh");
  expect(view.sensitive.join()).not.toContain("docs/b.md");
  expect(view.pending[0].paths).toEqual(["docs/b.md", "skills/x/scripts/run.sh", "external/project"]);
});

it("UP-01 已删除的历史附件只检查提交内的变更，无需登记", async () => {
  trace["ls-tree"] += "100644 blob metadata\t.solobase/skills/u.json\0" + "100644 blob metadata\tinbox/v/draft.json\0";
  trace.show = "commit:修改\0:000000 100644 0 first A\0skills/u/SKILL.md\0:000000 100644 0 second A\0inbox/v/files/a.txt\0:000000 100644 0 third A\0skills/u/run.sh\0";
  transport.lookup.mockImplementation(idArgs => Buffer.from(idArgs[1] === "metadata" ? '{"files":[{"path":"a.txt"}]}' : "历史内容"));
  const { view } = await review();
  expect(view.problems).toEqual([]);
  expect(view.sensitive).toContain("current skills/u/run.sh");
  expect(view.sensitive).toContain("current inbox/v/files/a.txt");
});

it("UP-01 已暂存的异动查索引原件，任意仓内新增文件能预览", async () => {
  await writeFiles(files.root, { "external/project":"额外文件" });
  trace["ls-files"] += "100644 new 0\tdocs/a.png\0";
  trace["ls-tree"] += "100644 blob old\tdocs/a.png\0";
  transport.status.mockReturnValue({ files: [
    { index: "M", working_dir: " ", path: "docs/a.png" },
    { index: "?", working_dir: "?", path: "external/project" },
  ] });
  transport.lookup.mockImplementation(args => Buffer.from(args[1] === "old" ? [0, 1] : [0, 1, 2]));
  const { view } = await review();
  expect(view.problems).toEqual([]);
  expect((await changeDiff(files.root, "external/project", "worktree")).content).toBe("额外文件");
  const diff = await changeDiff(files.root, "docs/a.png", "index");
  expect(diff).toMatchObject({ binary: true, before: { size: 2 }, after: { size: 3 } });
});

it("UP-01 已暂存的新增文本可看全文，修改文本走差异", async () => {
  trace["ls-files"] += "100644 text 0\tdocs/b.md\0";
  transport.status.mockReturnValue({ files: [
    { index: "A", working_dir: " ", path: "docs/b.md" },
    { index: "M", working_dir: " ", path: "_index.md" },
  ] });
  expect((await changeDiff(files.root, "docs/b.md", "index")).content).toBe("旧内容");
  expect((await changeDiff(files.root, "_index.md", "index")).patch).toBe("修改");
  expect(transport.diff.mock.calls[0][0]).toContain(":(literal)_index.md");
  const { view } = await review();
  expect(view.problems).toEqual([]);
  expect(transport.lookup).toHaveBeenCalledWith(["blob","text"]);
});

const toolId = "2fd94f95-2b3d-4aa8-980a-23a1c73ae28d";
const oldPath = "tools/" + toolId;
const namedPath = "tools/开发/前端/图示";
const toolIndex = { id: toolId, path: namedPath, revision: "a".repeat(64) };

function pendingTool(base: string, pointer?: unknown, includeManifest = true, extraPath?: string) {
  const entry = (id: string, key: string) => "100644 blob " + id + "\t" + key + "\0";
  const files = ["tool.yaml", "bin/demo.exe"];
  const pointerKey = ".solobase/locations/tools/" + toolId + ".json";
  const manifestKey = ".solobase/tools/" + toolId + ".json";
  const extraId = "ff77219e-22b5-4c92-8f3a-f15cf73883e8";
  const snapshot = files.map(file => entry("source", base + "/" + file)).join("")
    + (extraPath ? entry("extra", ".solobase/locations/tools/" + extraId + ".json") : "")
    + (pointer ? entry("pointer", pointerKey) : "")
    + (includeManifest ? entry("manifest", manifestKey) : "");
  trace.show = "commit:提交后已移走\0" + files.map(file => ":000000 100644 0 source A\0" + base + "/" + file + "\0").join("");
  transport.raw.mockImplementation(args => args[0] === "ls-tree" && args.at(-1) === "current" ? snapshot : trace[args[0]]);
  transport.lookup.mockImplementation(args => {
    if (args[1] === "extra") return Buffer.from(JSON.stringify({ ...toolIndex, path: extraPath, id: extraId }));
    if (args[1] === "pointer") return Buffer.from(JSON.stringify(pointer));
    if (args[1] === "manifest") return Buffer.from(JSON.stringify({ files: [{ path: "bin/demo.exe" }] }));
    return Buffer.from("文件");
  });
}

it.each([namedPath, "tools/图示", oldPath])("UP-01 RES-01 待推历史只核对发生变化的工具 %s", async base => {
  pendingTool(base, base === oldPath ? undefined : { ...toolIndex, path: base });
  const { view } = await review();
  expect(view.problems).toEqual([]);
  expect(view.sensitive).toContain("current " + base + "/bin/demo.exe");
  expect(transport.raw.mock.calls.filter(([args]) => args[0] === "ls-tree" && args.at(-1) === "current")).toHaveLength(0);
});

it.each([namedPath, "tools/开发"])("UP-01 RES-01 待推工具无需回读其他索引 %s", async extraPath => {
  pendingTool(namedPath, toolIndex, true, extraPath);
  expect((await review()).view.pending[0].paths).toContain(namedPath + "/tool.yaml");
  expect(transport.lookup).not.toHaveBeenCalledWith(["blob","extra"]);
});

it("UP-01 RES-01 只有历史文件也按 Git 路径列出", async () => {
  pendingTool(namedPath + "/bin", toolIndex);
  expect((await review()).view.pending[0].paths).toContain(namedPath + "/bin/tool.yaml");
});

it("UP-01 RES-01 待推工具包不受文件名和附件清单限制", async () => {
  pendingTool(namedPath, toolIndex);
  trace.show += ":000000 100644 0 x A\0" + namedPath + "/SKILL.md\0";
  expect((await review()).view.pending[0].paths).toContain(namedPath + "/SKILL.md");
  pendingTool(namedPath, toolIndex, false);
  expect((await review()).view.problems).toEqual([]);
});

it.each([{ ...toolIndex, id: "ff77219e-22b5-4c92-8f3a-f15cf73883e8" }, { ...toolIndex, path: "tools/../越界" },
  { ...toolIndex, path: "skills/其他" }, { ...toolIndex, revision: "损坏" }])(
  "UP-01 RES-01 待推工具不根据资料索引读取文件 %j", async pointer => {
    pendingTool(namedPath, pointer);
    expect((await review()).view.problems).toEqual([]);
    expect(transport.lookup).not.toHaveBeenCalledWith(["blob","pointer"]);
  },
);

it("UP-01 RES-01 旧位置与相近名称的 Git 变更各自列出", async () => {
  pendingTool(oldPath, toolIndex);
  expect((await review()).view.pending[0].paths).toContain(oldPath + "/bin/demo.exe");
  pendingTool(namedPath + "副本", toolIndex);
  expect((await review()).view.pending[0].paths).toContain(namedPath + "副本/tool.yaml");
});

it("UP-01 历史内容只报提交和文件，不在提示中显示原文", async () => {
  trace["ls-tree"] += "100644 blob metadata\t.solobase/skills/u.json\0";
  trace.show = "commit:修改\0:000000 100644 0 first A\0skills/u/run.sh\0";
  transport.lookup.mockReturnValue(Buffer.from("token=invalid-json-content"));
  const { view } = await review();
  expect(view.credentials).toEqual(["current skills/u/run.sh"]);
  expect(JSON.stringify(view)).not.toContain("invalid-json-content");
  transport.lookup.mockReturnValue(Buffer.from("{}"));
  expect((await review()).view.credentials).toEqual([]);
});

it("UP-01 未变链接与子模块不影响上传，预览不读取子模块的文件，其他用途仍拒绝链接", async () => {
  trace["ls-files"] += "120000 link 0\tdocs/link\0" + "160000 updated 0\tmodules/dep\0";
  trace["ls-tree"] += "160000 commit before\tmodules/dep\0";
  transport.status.mockReturnValue({ files: [{ index: "M", working_dir: " ", path: "modules/dep" }] });
  await expect(readTree(files.root)).rejects.toThrow("docs/link");
  const tree = await uploadTree(files.root);
  expect(tree.get("modules/dep")).toBe("gitlink:updated");
  expect((await review()).view.problems).toEqual([]);
  await expect(changeDiff(files.root, "modules/dep", "index")).rejects.toThrow("子模块");
  trace["ls-tree"] = "";
  await expect(changeDiff(files.root, "modules/dep", "index")).rejects.toThrow("子模块");
  expect(transport.lookup).not.toHaveBeenCalledWith(["blob", "updated"]);
  expect(transport.lookup).not.toHaveBeenCalledWith(["blob", "link"]);
});

it("UP-01 暂存凭据单独提示，历史链接只查 Git 对象，删除不读正文", async () => {
  transport.status.mockReturnValue({files:[{index:"M",working_dir:" ",path:"_index.md"}]});
  trace["ls-files"] = "100644 hidden 0\t_index.md\0";
  trace.show = "commit:修改\0:100644 000000 old 0 D\0outside/project\0:000000 120000 0 link A\0docs/link\0";
  transport.lookup.mockImplementation(args => Buffer.from(args[1] === "hidden" ? "password=fixture_only" : "原文"));
  const { view } = await review();
  expect(view.credentials).toEqual(["暂存区 _index.md"]);
  expect(view.problems).toEqual([]);
  expect(transport.lookup).not.toHaveBeenCalledWith(["blob", "0"]);
});

it("UP-01 根目录的约定文件不能指向其他目录", async () => {
  await symlink(files.root, path.join(files.root, "AGENTS.md"), "junction");
  transport.status.mockReturnValue({files:[{index:"?",working_dir:"?",path:"AGENTS.md"}]});
  await expect(review()).rejects.toThrow("链接");
});

it("UP-01 仅 Git 列出的路径需要读取，不依赖资料源清单", async () => {
  await writeFiles(files.root, { "docs/not-in-git.md": "token=fixture_ignored", "docs/draft.md":"新文" });
  transport.status.mockReturnValue({ files: [
    { path: "docs/new.md", from: "project/outside", index: "R", working_dir: " " },
    { path: "docs/draft.md", index: "?", working_dir: "?" },
  ] });
  const {view} = await review();
  expect(view.credentials).toEqual([]);
  expect(view.problems).toEqual([]);
  expect(view.entries.map(x=>x.path)).toEqual(["docs/draft.md","docs/new.md"]);
});

it("UP-01 旧文库仍能预览现有文本，但不读取受管链接或已消失的改动", async () => {
  const key = "docs/文章.md";
  await writeFiles(files.root, { [key]: "新文章" });
  transport.status.mockReturnValue({ files: [
    { path: key, index: "?", working_dir: "?" },
    { path: "_index.md", index: "M", working_dir: " " },
  ] });
  expect((await changeDiff(files.root, key)).content).toBe("新文章");
  expect((await changeDiff(files.root, "_index.md")).patch).toBe("修改");
  await writeFiles(files.root, { [key]: Buffer.alloc(1024 * 1024 + 1) });
  expect((await changeDiff(files.root, key)).tooLarge).toBe(true);
  transport.diff.mockReturnValue("Binary files a and b differ\n");
  expect((await changeDiff(files.root, "_index.md")).binary).toBe(true);
  await link(path.join(files.root, key), path.join(files.root, "docs/另存.md"));
  await expect(changeDiff(files.root, key, "worktree")).rejects.toThrow("链接");
  await expect(changeDiff(files.root, "docs/已丢弃.md", "worktree")).rejects.toThrow("已经没有");
});

it("UP-01 推送返回后仍须取得实际远端回执", async () => {
  const normal = transport.run.getMockImplementation()!;
  transport.run.mockImplementation(args => {
    const result = normal(args);
    if (args[0] === "ls-remote" && pushed) result.exitCode = 1;
    return result;
  });
  expect(await exercise()).toMatchObject({ status: "failed", message: expect.stringContaining("结果待核实") });
  expect(pushed).toBe(true);
});

it("UP-01 合并期间切换上游、修改远端或额外增添提交均停止推送", async () => {
  const normal = transport.run.getMockImplementation()!;
  for (const ref of [branch.replaceAll("upstream", "other"), branch.replace("main", "elsewhere")]) {
    settings.vaultBranch = "";
    trace["for-each-ref"] = branch;
    transport.run.mockImplementation(args => {
      if (args[0] === "merge") trace["for-each-ref"] = ref;
      return normal(args);
    });
    expect(await exercise()).toMatchObject({ status: "failed", message: expect.stringContaining("远端地址或分支") });
  }
  settings.vaultBranch = "main";
  trace["for-each-ref"] = branch;
  transport.run.mockImplementation(args => {
    if (args[0] === "merge") trace["rev-list"] += "extra\n";
    return normal(args);
  });
  expect(await exercise()).toMatchObject({ status: "failed", message: expect.stringContaining("待推历史") });
  expect(pushed).toBe(false);
});

it("UP-01 核对远端后本地分支前移，原有许可立刻失效", async () => {
  const normal = transport.run.getMockImplementation()!;
  transport.run.mockImplementation(args => {
    if (args[0] === "ls-remote") trace["for-each-ref"] = branch.replace("current", "other");
    return normal(args);
  });
  expect(await exercise()).toMatchObject({ status: "failed", message: expect.stringContaining("待推范围") });
  expect(pushed).toBe(false);
});

it("UP-01 工作区转换换行后只允许对应的 Git 对象，不能混入其他修改", async () => {
  const key = "_index.md";
  await writeFiles(files.root, { [key]: "hello\r\n" });
  trace["rev-list"] = "";
  const normalized = createHash("sha1").update("blob 6\0hello\n").digest("hex");
  transport.status.mockReturnValue({ files: [{ index: " ", working_dir: "M", path: key }] });
  trace["ls-files"] = "100644 " + normalized + " 0\t" + key + "\0";
  expect((await exercise()).status).toBe("success");
  trace["ls-files"] = "100644 other 0\t" + key + "\0";
  expect(await exercise()).toMatchObject({ status: "failed", message: expect.stringContaining("暂存区") });
  trace["ls-files"] = "";
  expect((await exercise()).status).toBe("failed");
  expect(pushed).toBe(false);
});

it("UP-01 核对期间消失的文件须刷新，缺失的冲突文件可以按删除解决", async () => {
  const path = "missing.md";
  transport.status.mockReturnValue({ files: [{ index: " ", working_dir: "M", path }] });
  await expect(review()).rejects.toMatchObject({ code: "ENOENT" });
  transport.status.mockReturnValue({ files: [{ index: "U", working_dir: "D", path }] });
  expect((await review()).approved.has(path)).toBe(false);
});

it("UP-01 大量删除按路径分批暂存，每一批均不可打断且不能夹带索引项目", async () => {
  const deleted = Array.from({ length: 100 }, (_, i) => "docs/" + String(i).padStart(3, "0") + "a".repeat(100) + ".md");
  transport.status.mockReturnValue({ files: [
    ...deleted.map(key => ({ index: " ", working_dir: "D", path: key })),
    { index: "M", working_dir: " ", path: "_index.md" },
  ] });
  expect((await exercise()).status).toBe("success");
  const batches = transport.run.mock.calls.filter(([args]) => args[0] === "add");
  expect(batches).toHaveLength(2);
  expect(batches.flatMap(([args]) => args.slice(2))).toEqual(deleted.map(key => ":(literal)" + key));
  for (const [, options] of batches) expect(options).toEqual({ killable: false });
});

it("UP-01 合并失败只在有冲突时标明冲突，普通故障保持失败", async () => {
  const normal = transport.run.getMockImplementation()!;
  transport.run.mockImplementation(args => args[0] === "merge" ? { stdout: "", exitCode: 1 } : normal(args));
  expect((await exercise()).status).toBe("failed");
  transport.conflict.mockReturnValue(["_index.md"]);
  expect(await exercise()).toMatchObject({ status: "conflict", result: { conflictFiles: ["_index.md"] } });
  expect(pushed).toBe(false);
});

it("UP-01 远端前移、拉取后分支切换和推送后失联均不能报成功", async () => {
  const normal = transport.run.getMockImplementation()!;
  transport.run.mockImplementation(args => args[0] === "ls-remote" ? { stdout: "other", exitCode: 0 } : normal(args));
  expect((await exercise()).status).toBe("failed");
  expect(pushed).toBe(false);
  transport.run.mockImplementation(args => args[0] === "push" ? { stdout: "", exitCode: 1 } : normal(args));
  expect((await exercise()).status).toBe("failed");
  transport.run.mockImplementation(args => {
    if (args[0] === "fetch") trace["for-each-ref"] = branch.replace("refs/heads/review", "refs/heads/other");
    return normal(args);
  });
  expect((await exercise()).status).toBe("failed");
  expect(pushed).toBe(false);
});

it("UP-01 只预览当前差异，新增文本显示全文、密钥隐藏、二进制只对比元信息", async () => {
  const key = "docs/文章.md";
  transport.status.mockReturnValue({ files: [{ path: key, index: "?", working_dir: "?" }] });
  await writeFiles(files.root, { [key]: "全文" });
  expect((await changeDiff(files.root, key, "worktree")).content).toBe("全文");
  await writeFiles(files.root, { [key]: "token=fixture_only" });
  await expect(changeDiff(files.root, key, "worktree")).rejects.toThrow("凭据");
  await writeFiles(files.root, { [key]: Buffer.from([0, 13]) });
  const binary = await changeDiff(files.root, key, "worktree");
  expect(binary.binary).toBe(true);
  expect(binary.after?.size).toEqual(2);
  expect(binary.after?.version).toEqual(binary.after?.digest.slice(0, 12));
  expect(binary.before).toBeUndefined();
});
