import { execFileSync } from "node:child_process";

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** 把 dir 变成 git 仓库，提交现有的文件，推到 remote（一个空目录，在里面建本地裸仓库当远端），返回 remote */
export function makeRepo(dir: string, remote: string): string {
  git(remote, "init", "-q", "--bare", "--initial-branch=main");
  git(dir, "init", "-q", "--initial-branch=main");
  for (const [key, value] of [
    ["user.name", "SoloLog Test"],
    ["user.email", "test@example.invalid"],
    ["core.autocrlf", "false"],
    ["commit.gpgsign", "false"],
  ]) {
    git(dir, "config", key, value);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "remote", "add", "origin", remote);
  git(dir, "push", "-q", "-u", "origin", "main");
  return remote;
}

/** 远端 main 上最新一次提交的说明 */
export function remoteHead(remote: string): string {
  return git(remote, "log", "-1", "--format=%s", "main").trim();
}
