import { spawn } from "node:child_process";
import path from "node:path";
import { execa } from "execa";
import { AppError } from "./contract/errors.ts";
import { isFile } from "./util/fsx.ts";

/**
 * 用 PowerShell 找：先按 PATH（等于 `where typora.exe`），再看注册表 App Paths 的登记（当前用户、本机）。
 * 不直接用 `where`、`reg query`：它们按控制台代码页（中文 Windows 上是 GBK）输出，
 * 装在中文目录里的路径（比如 C:\软件安装\Typora）读回来是乱码。这里让 PowerShell 用 UTF-8 输出。
 */
export const FIND_TYPORA_SCRIPT = [
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$found = (Get-Command typora.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source",
  "foreach ($hive in @('HKCU', 'HKLM')) {",
  "  if (-not $found) {",
  "    $key = Get-ItemProperty -LiteralPath \"$($hive):\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\Typora.exe\" -ErrorAction SilentlyContinue",
  "    if ($key) { $found = $key.'(default)' }",
  "  }",
  "}",
  "if ($found) { $found }",
].join("\n");

/** Windows 上 Typora 常见的安装位置（E-11），按顺序找 */
export function windowsCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs", "Typora"),
    env.USERPROFILE && path.join(env.USERPROFILE, "AppData", "Local", "Programs", "Typora"),
    env.ProgramFiles && path.join(env.ProgramFiles, "Typora"),
    env["ProgramFiles(x86)"] && path.join(env["ProgramFiles(x86)"], "Typora"),
  ];
  return roots.filter((root): root is string => Boolean(root)).map((root) => path.join(root, "Typora.exe"));
}

/** 找到的路径可能带引号 */
function unquote(value: string): string {
  return value.trim().replace(/^"(.*)"$/, "$1");
}

/** E-11 的查找顺序：常见的安装位置、PATH、注册表 App Paths。找不到返回 null */
export async function findTyporaOnWindows(): Promise<string | null> {
  for (const candidate of windowsCandidates()) {
    if (await isFile(candidate)) {
      return candidate;
    }
  }
  let output: string;
  try {
    const result = await execa("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", FIND_TYPORA_SCRIPT], {
      windowsHide: true,
      reject: false,
      timeout: 10_000,
    });
    output = result.stdout;
  } catch {
    output = "";
  }
  const found = unquote(output.split(/\r?\n/).find((line) => line.trim()) ?? "");
  return found && (await isFile(found)) ? found : null;
}

/** 分离启动，不等它退出；启动不了（ENOENT 等）时抛出。只是放出去不管，用 Node 自带的 spawn 就够了 */
function launchDetached(program: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * 用本机的 Typora 打开文件（E-11）。Windows 上依次找常见位置、`where`、注册表 App Paths，
 * 都没有再直接执行 typora.exe（PATH 里有就能起来）；macOS 用 `open -a Typora`。找不到时报 typora_missing。
 */
export async function openInTypora(file: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === "darwin") {
    const result = await execa("open", ["-a", "Typora", file], { reject: false });
    if (result.exitCode !== 0) {
      throw new AppError("typora_missing", "没有找到 Typora");
    }
    return;
  }
  const program = (await findTyporaOnWindows()) ?? "typora.exe";
  try {
    await launchDetached(program, [file]);
  } catch {
    throw new AppError("typora_missing", "没有找到 Typora");
  }
}
