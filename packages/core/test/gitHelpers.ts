import { execFileSync } from "node:child_process";
import { tempDir, writeFiles } from "./helpers.ts";

/** 在 cwd 里跑一条 git 命令，返回标准输出 */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 测试用的仓库设置：提交人、不转换换行符（pull 的策略不设，和没配过的电脑一样） */
export function configureRepo(dir: string): void {
  git(dir, "config", "user.name", "SoloLog Test");
  git(dir, "config", "user.email", "test@example.invalid");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
}

export interface RepoPair {
  /** 本地「远端」：一个裸仓库 */
  remote: string;
  /** 工作仓库，已经推送过第一次提交，跟踪 origin/main */
  work: string;
}

/** 建一个裸仓库当远端，再建工作仓库写入 files、提交、推送 */
export async function makeRepoPair(files: Record<string, string>): Promise<RepoPair> {
  const remote = await tempDir("remote");
  git(remote, "init", "-q", "--bare", "--initial-branch=main");
  const work = await tempDir("work");
  git(work, "init", "-q", "--initial-branch=main");
  configureRepo(work);
  await writeFiles(work, files);
  git(work, "add", ".");
  git(work, "commit", "-q", "-m", "init");
  git(work, "remote", "add", "origin", remote);
  git(work, "push", "-q", "-u", "origin", "main");
  return { remote, work };
}

/** 再克隆一份（模拟另一台电脑） */
export async function cloneRepo(remote: string): Promise<string> {
  const dir = await tempDir("clone");
  // clone 时就不转换换行符：先按系统的 autocrlf=true（GitHub 的 Windows 机器）检出成 CRLF、再改设置的话，
  // 每个文件都算改过，commit -am 会把别的文件一起提交上去，合并时冲突
  git(dir, "clone", "-q", "-c", "core.autocrlf=false", remote, ".");
  configureRepo(dir);
  return dir;
}

/** 远端 main 上的最新提交信息 */
export function remoteHeadMessage(remote: string): string {
  return git(remote, "log", "-1", "--format=%s", "main").trim();
}
