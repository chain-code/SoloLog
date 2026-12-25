import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  cleanLine,
  commandNotFound,
  formatCommand,
  MAC_EXTRA_PATHS,
  runStreaming,
  splitCommandLine,
  withExtraPaths,
} from "../../src/jobs/process.ts";

const node = process.execPath;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(check: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return check();
}

describe("拉起命令（docs/architecture.md 5.2 节）", () => {
  it("设置里的命令行按空格切开，支持引号；日志里带空格的参数加引号", () => {
    expect(splitCommandLine('  hugo --minify -d "../my site" ')).toEqual(["hugo", "--minify", "-d", "../my site"]);
    expect(formatCommand("git", ["commit", "-m", "docs: update 2026-11-23 10:00:00"])).toBe(
      'git commit -m "docs: update 2026-11-23 10:00:00"',
    );
  });

  it("J-3 输出去掉 \\r：行尾的去掉，用 \\r 覆盖的只留最后一段", () => {
    expect(cleanLine("done\r")).toBe("done");
    expect(cleanLine("Receiving 10%\rReceiving 100%")).toBe("Receiving 100%");
  });

  it("P-7 macOS 上 PATH 后面补常见的位置，别的系统不动", () => {
    expect(withExtraPaths("/usr/bin:/custom", "darwin")).toBe(["/usr/bin", "/custom", ...MAC_EXTRA_PATHS.filter((item) => item !== "/usr/bin")].join(":"));
    expect(withExtraPaths("C:\\Windows", "win32")).toBe("C:\\Windows");
  });

  it("P-7 找不到命令时写明是哪个命令", () => {
    expect(commandNotFound("hugo", "darwin").message).toBe(
      "未找到命令 hugo。请确认已安装，并确保桌面应用可访问该命令（已自动尝试 /opt/homebrew/bin 与 /usr/local/bin）",
    );
    expect(commandNotFound("hugo", "win32").message).toBe("未找到命令 hugo。请确认已安装并在 PATH 中可用");
    expect(commandNotFound("hugo").code).toBe("command_not_found");
  });

  it("J-3 标准输出、错误输出逐行交出来，空行不报；退出码交给调用方", async () => {
    const lines: Array<[string, string]> = [];
    const output = await runStreaming(
      node,
      ["-e", "console.log('第一行\\n\\n第二行'); console.error('出错了'); process.exit(3)"],
      { cwd: process.cwd(), onLine: (stream, line) => lines.push([stream, line]) },
    );
    expect(output.exitCode).toBe(3);
    expect(lines).toContainEqual(["stdout", "第一行"]);
    expect(lines).toContainEqual(["stdout", "第二行"]);
    expect(lines).toContainEqual(["stderr", "出错了"]);
    expect(lines.filter(([, line]) => line === "")).toHaveLength(0);
    expect(output.stdout).toContain("第二行");
  });

  it("J-3 P-1 推送只写回车还没换行，日志已能看到进度，此时仍可取消", async () => {
    const controller = new AbortController();
    const lines: string[] = [];
    const running = runStreaming(node, ["-e", "process.stderr.write('Writing objects: 33%\\r'); setTimeout(() => {}, 5000)"], {
      cwd: process.cwd(),
      stderrProgress: true,
      signal: controller.signal,
      onLine: (_, line) => lines.push(line),
    });
    const visible = await waitUntil(() => lines.length > 0, 3000);
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    expect(visible).toBe(true);
    expect(lines).toEqual(["Writing objects: 33%"]);
  });

  it("J-3 推送保留数据量、速率和远端警告，回车换行不重复，原始错误输出不变", async () => {
    const lines: string[] = [];
    const text = "写入对象: 33%, 1 MiB | 240 KiB/s  \r写入对象: 100%, done.\r\nremote: warning: 大文件";
    const output = await runStreaming(node, ["-e", "process.stderr.write(" + JSON.stringify(text) + ")"], {
      cwd: process.cwd(),
      stderrProgress: true,
      onLine: (stream, line) => lines.push(stream + " " + line),
    });
    expect(lines).toEqual(["stderr 写入对象: 33%, 1 MiB | 240 KiB/s", "stderr 写入对象: 100%, done.", "stderr remote: warning: 大文件"]);
    expect(output.stderr).toBe(text);
  });

  it("P-7 程序不存在时报 command_not_found", async () => {
    await expect(runStreaming("sololog-no-such-program", [], { cwd: process.cwd() })).rejects.toMatchObject({
      code: "command_not_found",
      details: { command: "sololog-no-such-program" },
    });
  });

  it("J-4 取消时结束整个进程树（连同它拉起的子进程），报 cancelled", async () => {
    const controller = new AbortController();
    let childPid = 0;
    const script = [
      "const { spawn } = require('node:child_process');",
      "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "console.log('child ' + child.pid);",
      "setInterval(() => {}, 1000);",
    ].join("\n");
    const running = runStreaming(node, ["-e", script], {
      cwd: process.cwd(),
      signal: controller.signal,
      onLine: (_stream, line) => {
        const match = /^child (\d+)$/.exec(line);
        if (match) {
          childPid = Number(match[1]);
          controller.abort();
        }
      },
    });
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    expect(childPid).toBeGreaterThan(0);
    expect(await waitUntil(() => !alive(childPid))).toBe(true);
  });

  it("J-4 写 .git/index 这类不能中途结束的命令：取消时让它跑完（免得留下锁文件）", async () => {
    const controller = new AbortController();
    const running = runStreaming(node, ["-e", "setTimeout(() => console.log('跑完了'), 300)"], {
      cwd: process.cwd(),
      signal: controller.signal,
      killable: false,
    });
    setTimeout(() => controller.abort(), 50);
    const output = await running;
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toBe("跑完了");
  });

  it("J-4 不能中途结束的命令取消后一直不结束（比如提交钩子卡住了）：等过了时间才强行结束，先告诉调用方", async () => {
    const controller = new AbortController();
    let pid = 0;
    let warned = false;
    const running = runStreaming(node, ["-e", "console.log('pid ' + process.pid); setInterval(() => {}, 1000)"], {
      cwd: process.cwd(),
      signal: controller.signal,
      killable: false,
      graceMs: 300,
      onForceKill: () => {
        warned = true;
      },
      onLine: (_stream, line) => {
        const match = /^pid (\d+)$/.exec(line);
        if (match) {
          pid = Number(match[1]);
          controller.abort();
        }
      },
    });
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    expect(warned).toBe(true);
    expect(await waitUntil(() => !alive(pid))).toBe(true);
  });

  it("J-4 结束命令以后，脱离了它的进程树、又占着输出管道的程序（Windows 上 git 钩子里的 sleep 这类）不会让它一直不结束", async () => {
    const controller = new AbortController();
    let orphan = 0;
    // 中间进程拉起一个继承输出管道、自己另立门户（detached）的孙进程后退出：孙进程不在命令的进程树里了
    const spawner = [
      "const { spawn } = require('node:child_process');",
      "const g = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit', detached: true });",
      "console.log('orphan ' + g.pid);",
      "process.exit(0);",
    ].join(" ");
    const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(spawner)}], { stdio: 'inherit' }); setInterval(() => {}, 1000);`;
    const started = Date.now();
    const running = runStreaming(node, ["-e", script], {
      cwd: process.cwd(),
      signal: controller.signal,
      abandonMs: 500,
      onLine: (_stream, line) => {
        const match = /^orphan (\d+)$/.exec(line);
        if (match) {
          orphan = Number(match[1]);
          controller.abort();
        }
      },
    });
    try {
      await expect(running).rejects.toMatchObject({ code: "cancelled" });
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      if (orphan && alive(orphan)) {
        process.kill(orphan);
      }
    }
  });

  it("P-7 带相对路径的程序按命令执行的目录找", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "sololog-relative-"));
    try {
      await mkdir(path.join(dir, "bin"));
      const script = path.join(dir, "bin", "hello.mjs");
      await writeFile(script, "console.log('你好')");
      const output = await runStreaming(node, ["bin/hello.mjs"], { cwd: dir });
      expect(output.stdout).toBe("你好");
      await expect(runStreaming("./bin/没有这个程序.exe", [], { cwd: dir })).rejects.toMatchObject({ code: "command_not_found" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "win32")("P-7、A-1 Windows：不拉起应用当前目录里的同名程序，只认 PATH 里的目录", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "sololog-cwd-"));
    const onPath = path.join(dir, "在 PATH 里");
    try {
      await mkdir(onPath);
      await writeFile(path.join(dir, "sololog-probe.cmd"), "@echo off\r\n");
      const module = pathToFileURL(path.resolve(import.meta.dirname, "..", "..", "src", "jobs", "process.ts")).href;
      const resolve = (extra: string) => {
        const script = `import { resolveProgram } from ${JSON.stringify(module)}; console.log(String(await resolveProgram("sololog-probe")));`;
        const env = { ...process.env, PATH: `${process.env.PATH ?? ""};${extra}` };
        const result = spawnSync(node, ["--input-type=module", "-e", script], { cwd: dir, env, encoding: "utf8" });
        return result.stdout.trim();
      };
      // 从放着同名程序的目录启动：不认；PATH 里写的「.」也不认
      expect(resolve("")).toBe("null");
      expect(resolve(".")).toBe("null");
      // PATH 里的目录（带引号、末尾带斜杠也行）照常找到，不会先找到当前目录那个
      await writeFile(path.join(onPath, "sololog-probe.cmd"), "@echo off\r\n");
      expect(resolve(onPath).toLowerCase()).toBe(path.join(onPath, "sololog-probe.cmd").toLowerCase());
      expect(resolve(`"${onPath}\\"`).toLowerCase()).toBe(path.join(onPath, "sololog-probe.cmd").toLowerCase());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("J-4 已经取消了就不再拉起", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runStreaming(node, ["-e", ""], { cwd: process.cwd(), signal: controller.signal })).rejects.toMatchObject({
      code: "cancelled",
    });
  });
});
