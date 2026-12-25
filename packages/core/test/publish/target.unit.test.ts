import { createHash } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsSchema, type Settings } from "../../src/contract/settings.ts";
import type { JobContext } from "../../src/jobs/runner.ts";
import { readReceipt } from "../../src/publish/receipt.ts";
import { complete, deliver, deployment, type Target } from "../../src/publish/target.ts";
import { sha256Hex } from "../../src/util/hash.ts";
import { cleanupTempDirs, tempDir, writeFiles } from "../helpers.ts";

// 真实 Git 用 target.test.ts，以下在指定步骤切断响应或替换目标，验证核对失败时的行为。
const git = vi.hoisted(() => ({
  remote: vi.fn(), merge: vi.fn(), raw: vi.fn(), run: vi.fn(), stream: vi.fn(), blob: vi.fn(),
}));
vi.mock("../../src/git/git.ts", () => ({
  gitQuery: () => ({ raw: git.raw, binaryCatFile: git.blob }),
  inspectRepo: git.remote,
  mergeInProgress: git.merge,
  gitStepEnv: () => ({}),
  runGit: (_job: JobContext, _root: string, args: string[], options: object) => git.run(args, options),
}));
vi.mock("../../src/jobs/process.ts", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/jobs/process.ts")>(), runStreaming: git.stream,
}));

const url = "https://example.invalid/user/site";
const remote = { push: url, branch: "site" };
const ref = "refs/heads/site";
const head = "a".repeat(40);
const oid = "d670460b4b4aece5915caf5c68d12f560a9fe3e4";
const content = "test content\n";
const manifest = { "index.html": sha256Hex(content) };
const index = "100644 " + oid + " 0\tindex.html\0";
const tree = "100644 blob " + oid + "\tindex.html\0";
const result = (stdout = "", exitCode = 0) => ({ stdout, exitCode });
const lsRemote = (id: string) => result(id ? id + "\t" + ref : "");
let settings: Settings;
let output: string;
let data: string;
let trace: Record<string, string>;
let tip: string;
let job: JobContext;
const review = (patch: Partial<Settings> = {}) => deployment({ ...settings, ...patch }, data);
const publish = (target: Target, recheck = async () => {}) => deliver(job, target, output, manifest, recheck);

function run(args: string[]) {
  if (args.includes("add")) {
    if (args.at(-1) !== "index.html") throw new Error("未按路径暂存");
    trace["ls-files"] = index;
  }
  if (args.includes("commit")) {
    trace["for-each-ref"] = ref + " " + head;
    trace["ls-tree"] = tree;
  }
  if (args.includes("push")) tip = head;
  return lsRemote(tip);
}

beforeEach(async () => {
  const root = await tempDir();
  await mkdir(path.join(root, ".git"));
  settings = settingsSchema.parse({ deployRepoPath: root, deployRepoUrl: url, deployBranch: "site" });
  output = await tempDir();
  data = await tempDir();
  await writeFiles(output, { "index.html": content });
  job = { checkCancelled: vi.fn(), stage: vi.fn(), log: vi.fn(), result: vi.fn(), skip: vi.fn(), id: "publish-1" } as unknown as JobContext;
  tip = "";
  trace = { "ls-files": "", "rev-parse": "sha1", "for-each-ref": "", "ls-remote": url, "rev-list": head, "ls-tree": "" };
  trace.config = "";
  git.raw.mockImplementation(([name, flag]) => flag === "-uz" ? "" : trace[name]);
  git.remote.mockReturnValue(remote);
  git.merge.mockReturnValue(false);
  git.stream.mockImplementation(() => lsRemote(tip));
  git.run.mockImplementation(run);
});

afterEach(async () => {
  vi.resetAllMocks();
  await cleanupTempDirs();
});

it("PUB-02 核对绑定地址、唯一分支、重写和凭据，远端异常不解释成空仓", async () => {
  await expect(review({ deployRepoUrl: "" })).rejects.toThrow("填写");
  await expect(review({ deployRepoUrl: url + ".git" })).rejects.toThrow("地址不一致");
  await expect(review({ deployBranch: "" })).rejects.toThrow("分支");
  await expect(review({ vaultUrl: "git@example.invalid:user/site.git" })).rejects.toThrow("同一远端");
  git.remote.mockReturnValueOnce({ ...remote, push: "https://user:password@example.invalid/repo" });
  await expect(review()).rejects.toThrow("凭据");
  git.remote.mockReturnValueOnce({ ...remote, push: "file:///invalid" });
  await expect(review({ deployRepoUrl: "file:///invalid" })).rejects.toThrow("填写");
  trace["ls-remote"] = url + ".git";
  await expect(review()).rejects.toThrow("地址已被");
  trace["ls-remote"] = url;
  trace.config = "url.elsewhere.pushinsteadof\nhttps://example.invalid\0";
  await expect(review()).rejects.toThrow("地址已被");
  trace.config = "url.elsewhere.pushinsteadof\nhttps://other.invalid\0";
  git.stream.mockReturnValueOnce(result("", 1));
  await expect(review()).rejects.toThrow("远端");
  git.stream.mockReturnValueOnce(lsRemote("invalid"));
  await expect(review()).rejects.toThrow("未知");
  git.stream.mockReturnValueOnce(result(head + "\trefs/heads/main"));
  await expect(review()).rejects.toThrow("未知");
  git.merge.mockReturnValueOnce(true);
  await expect(review()).rejects.toThrow("未完成的合并");
});

it("PUB-02 预检后改变远端、提交、暂存或 Git 根，无一可写入", async () => {
  const target = await review();
  tip = head;
  await expect(publish(target)).rejects.toThrow("基线已变化");
  tip = "";
  trace["for-each-ref"] = ref + " " + head;
  await expect(publish(target)).rejects.toThrow("基线已变化");
  trace["for-each-ref"] = "";
  trace["ls-files"] = index;
  await expect(publish(target)).rejects.toThrow("部署暂存区有未审改动，请核对 index.html");
  trace["ls-files"] = "";
  const dir = path.join(target.root, ".git");
  await rename(dir, dir + "-old");
  await mkdir(dir);
  await expect(publish(target)).rejects.toThrow("部署根已变化");
});

it("PUB-02 暂存按核准路径逐批执行，过滤器改写阻止提交", async () => {
  const target = await review();
  git.run.mockImplementation((args: string[]) => {
    const value = run(args);
    if (args.includes("add")) trace["ls-files"] = index.replace(oid, "other");
    return value;
  });
  await expect(publish(target)).rejects.toThrow("部署暂存区与核准原件不一致");
  expect(job.stage).not.toHaveBeenCalledWith("commit");
});

it("PUB-02 提交中断后按实际暂存恢复，未审的索引拒绝继续", async () => {
  const target = await review();
  git.run.mockImplementation((args: string[]) => {
    if (args.includes("commit")) throw new Error("钩子中止");
    return run(args);
  });
  await expect(publish(target)).rejects.toThrow("钩子中止");
  expect((await readReceipt(target.receipt))?.step).toBe("staged");
  trace["ls-files"] = index.replace(oid, "unexpected");
  await expect(review()).rejects.toThrow("暂存区");
  trace["ls-files"] = index;
  const resume = await review();
  expect(resume.recovery).toContain("已写入");
  git.run.mockImplementation(run);
  await expect(publish(resume)).resolves.toBe(head);
  expect(tip).toBe(head);
});

it("PUB-02 推送前复检授权后发现远端变化，重新对账；只交付指定提交、未确认送达不更新基线", async () => {
  const target = await review();
  let checks = 0;
  await expect(publish(target, async () => {
    if (++checks === 2) tip = "b".repeat(40);
  })).rejects.toThrow("远端已变化");
  tip = "";
  const retry = await review();
  expect(retry.recovery).toContain("待推");
  expect(retry.prior).toEqual({ head: "", files: {} });
  git.run.mockImplementation((args: string[]) => args.includes("push") ? result("", 1) : run(args));
  await expect(publish(retry)).rejects.toThrow("未核实推送送达");
  expect((await readReceipt(target.receipt))?.step).toBe("committed");
  git.run.mockImplementation(run);
  const again = await review();
  await expect(publish(again)).resolves.toBe(head);
  expect(git.run).toHaveBeenCalledWith(["push", "--no-follow-tags", "--recurse-submodules=no", "--", url, head + ":" + ref], { allowFailure: true });
  expect(git.run).toHaveBeenCalledWith(["ls-remote", "--refs", "--", url, ref], { allowFailure: true });
  expect(git.run).toHaveBeenCalledWith(expect.arrayContaining(["add", "--", "index.html"]), { killable: false });
  expect(git.run).toHaveBeenCalledWith(["commit", "-m", expect.stringMatching(/^docs: update /)], { killable: false });
  expect((await readReceipt(target.receipt))?.step).toBe("verified");
  const sent = await review();
  expect(sent.prior).toBeUndefined();
  git.run.mockClear();
  await publish(sent);
  expect(git.run).not.toHaveBeenCalledWith(expect.arrayContaining(["push"]), expect.anything());
  await complete(sent);
  const ordinary = await review();
  await publish(ordinary);
  expect(git.run).toHaveBeenCalledWith(expect.arrayContaining(["push"]), expect.anything());
});

it("PUB-02 钩子改写父提交不推送", async () => {
  trace["rev-list"] = head + " unexpected";
  await expect(publish(await review())).rejects.toThrow("父提交");
  expect(tip).toBe("");
});

it("PUB-02 推送前最终授权核验期间工作树被替换必须停下", async () => {
  const target = await review();
  let checks = 0;
  await expect(publish(target, async () => {
    if (++checks === 2) await writeFile(path.join(target.root, "index.html"), "第三方修改");
  })).rejects.toThrow("部署工作树");
  expect(tip).toBe("");
});

it("PUB-02 已证实送达但基线缺失的新批次可重审全站，待推时禁止替换产物", async () => {
  git.run.mockImplementation((args: string[]) => args.includes("push") ? result("", 1) : run(args));
  await expect(publish(await review())).rejects.toThrow("未核实推送送达");
  await writeFiles(output, { "index.html": "新整站" });
  const retry = async () => deliver(job, await review(), output, { "index.html": sha256Hex("新整站") }, async () => {});
  await expect(retry()).rejects.toThrow("清单不一致");
  tip = head;
  git.run.mockImplementation((args: string[]) => {
    if (args.includes("add")) throw new Error("开始交付新清单");
    return run(args);
  });
  await expect(retry()).rejects.toThrow("开始交付新清单");
});

it("PUB-02 本地绝对路径只允许独立裸仓，可沿用仅存目录的兼容绑定", async () => {
  const local = await tempDir();
  git.remote.mockReturnValue({ ...remote, push: local });
  trace["ls-remote"] = local;
  const patch = { deployRepoUrl: "", deployBranch: "" };
  await expect(review(patch)).rejects.toThrow("独立裸仓库");
  git.raw.mockImplementation(([name, flag]) => flag === "--is-bare-repository" ? "true" : flag === "-uz" ? "" : trace[name]);
  await expect(review(patch)).resolves.toMatchObject({ remote: local });
  await expect(review({ ...patch, deployBranch: "other" })).rejects.toThrow("分支");
});

it("PUB-02 空仓和其他部署根各自对账，.git 文件不可替代仓库目录", async () => {
  const first = await review();
  await complete(first);
  const root = await tempDir();
  await writeFile(path.join(root, ".git"), "gitdir: external-dir");
  await expect(review({ deployRepoPath: root })).rejects.toThrow("独立目录");
  const second = await tempDir();
  await mkdir(path.join(second, ".git"));
  expect((await review({ deployRepoPath: second })).receipt).not.toBe(first.receipt);
});

it("PUB-02 交付中断后人工写入的文件不算核准产物", async () => {
  const target = await review();
  job.checkCancelled = () => { throw new Error("取消交付"); };
  await expect(publish(target)).rejects.toThrow("取消交付");
  await writeFiles(target.root, { "user.html": "自用" });
  await expect(review()).rejects.toThrow("部署工作树");
});

it("PUB-02 已核对的提交在推送前变化时停下", async () => {
  const target = await review();
  let checks = 0;
  await expect(publish(target, async () => {
    if (++checks === 2) trace["for-each-ref"] = ref + " " + "b".repeat(40);
  })).rejects.toThrow("实际部署提交已变化");
  expect(tip).toBe("");
});

it("PUB-02 提交命令返回成功但实际没有提交时不可送达", async () => {
  git.run.mockImplementation((args: string[]) => args.includes("commit") ? result() : run(args));
  await expect(publish(await review())).rejects.toThrow("没有可核实的部署提交");
});

it("PUB-02 无改动的推送报错不能凭远端原有提交报成功", async () => {
  const sent = await review();
  await publish(sent);
  await complete(sent);
  git.run.mockImplementation((args: string[]) => args.includes("push") ? result("", 1) : run(args));
  await expect(publish(await review())).rejects.toThrow("推送失败");
  git.run.mockClear().mockImplementation(run);
  await publish(await review());
  expect(git.run).toHaveBeenCalledWith(expect.arrayContaining(["push"]), expect.anything());
});

it("PUB-02 待推时用远端唯一父提交的原始二进制核实公开基线，损坏对象与父提交错位都拦截", async () => {
  const previous = "b".repeat(40);
  const old = Buffer.from([0, 255, 128]);
  const blob = createHash("sha1").update("blob 3\0").update(old).digest("hex");
  tip = previous;
  trace["for-each-ref"] = ref + " " + previous;
  trace["ls-files"] = index.replace(oid, blob);
  trace["rev-list"] = head + " " + previous;
  git.raw.mockImplementation((args: string[]) => {
    if (args[0] === "ls-tree" && args.at(-1) === previous) return tree.replace(oid, blob);
    return args[1] === "-uz" ? "" : trace[args[0]];
  });
  await writeFiles(settings.deployRepoPath, { "index.html": old });
  const target = await review();
  expect(target.prior).toBeUndefined();
  git.run.mockImplementation((args: string[]) => args.includes("push") ? result("", 1) : run(args));
  await expect(publish(target)).rejects.toThrow("未核实推送送达");
  git.blob.mockReturnValue(old);
  const retry = await review();
  expect(retry.prior).toEqual({ head: previous, files: { "index.html": sha256Hex(old) } });
  expect(retry.files).toEqual(manifest);
  git.blob.mockReturnValue(Buffer.from("替换"));
  await expect(review()).rejects.toThrow("旧部署对象");
  trace["rev-list"] = head + " invalid";
  await expect(review()).rejects.toThrow("父提交");
});
