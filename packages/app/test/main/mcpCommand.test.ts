import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { dataDirForMcp, mcpCommandOf, quoteArg } from "../../src/main/mcpCommand.ts";

const WINDOWS = {
  command: "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\SoloLog.exe",
  script: "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\resources\\mcp\\sololog-mcp.mjs",
  available: true,
};

it("MCP-01 新登记的五种写法只把独立凭据放在环境并锁定本次资料根", () => {
  const root = "C:\\docs\\资料库";
  const token = "ab".repeat(32);
  const commands = mcpCommandOf(WINDOWS, "win32", { root, token });
  const client = JSON.parse(commands.json).mcpServers.sololog;
  expect(client.args).toEqual([WINDOWS.script, "--vault", root]);
  expect(client.env.SOLOBASE_MCP_TOKEN).toBe(token);
  for (const value of [commands.claudeAdd, commands.codexAdd, commands.codexToml, commands.dshYaml]) {
    expect(value).toContain("SOLOBASE_MCP_TOKEN");
    expect(value).toContain("--vault");
  }
  expect(commands.warnings.join()).not.toContain(token);
});
const MAC = {
  command: "/Applications/SoloLog.app/Contents/MacOS/SoloLog",
  script: "/Applications/SoloLog.app/Contents/Resources/mcp/sololog-mcp.mjs",
  available: false,
};

describe("C-8 登记 MCP 的写法（docs/architecture.md 第 8 节）", () => {
  it("C-8 Claude Code 的一行命令：选项在名字前面，名字不紧跟 --env，-- 后面是程序和单文件；Windows 用双引号", () => {
    const result = mcpCommandOf(WINDOWS, "win32");
    expect(result.claudeAdd).toBe(
      'claude mcp add --env ELECTRON_RUN_AS_NODE=1 --transport stdio --scope user sololog -- "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\SoloLog.exe" "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\resources\\mcp\\sololog-mcp.mjs"',
    );
    expect(result.available).toBe(true);
  });

  it("C-8 Codex：一行命令（名字在选项前面），另给 config.toml 的一段；Windows 路径用字面字符串，反斜杠不转义", () => {
    const result = mcpCommandOf(WINDOWS, "win32");
    expect(result.codexAdd).toBe(
      'codex mcp add sololog --env ELECTRON_RUN_AS_NODE=1 -- "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\SoloLog.exe" "C:\\Users\\me\\AppData\\Local\\Programs\\SoloLog\\resources\\mcp\\sololog-mcp.mjs"',
    );
    expect(result.codexToml).toBe(
      ["[mcp_servers.sololog]", `command = '${WINDOWS.command}'`, `args = ['${WINDOWS.script}']`, "env = { ELECTRON_RUN_AS_NODE = '1' }"].join("\n"),
    );
    expect(mcpCommandOf(MAC, "darwin").codexAdd).toBe(
      "codex mcp add sololog --env ELECTRON_RUN_AS_NODE=1 -- '/Applications/SoloLog.app/Contents/MacOS/SoloLog' '/Applications/SoloLog.app/Contents/Resources/mcp/sololog-mcp.mjs'",
    );
    // 路径里有单引号：改用双引号，反斜杠写两个
    expect(mcpCommandOf({ ...WINDOWS, command: "C:\\it's\\SoloLog.exe" }, "win32").codexToml).toContain('command = "C:\\\\it\'s\\\\SoloLog.exe"');
  });

  it("C-8 DeepSeek Harness：mcp-manager 的 servers 里加 sololog，是合格的 YAML；路径里有单引号也还原得出来", () => {
    for (const launch of [WINDOWS, MAC, { ...MAC, command: "/Users/o'brien/SoloLog" }]) {
      expect(parseYaml(mcpCommandOf(launch, "win32").dshYaml)).toEqual([
        {
          id: "mcp-manager",
          config: {
            servers: {
              sololog: { transport: "stdio", command: launch.command, args: [launch.script], env: { ELECTRON_RUN_AS_NODE: "1" } },
            },
          },
        },
      ]);
    }
  });

  it("C-8 macOS 用单引号", () => {
    const result = mcpCommandOf(MAC, "darwin");
    expect(result.claudeAdd).toBe(
      "claude mcp add --env ELECTRON_RUN_AS_NODE=1 --transport stdio --scope user sololog -- '/Applications/SoloLog.app/Contents/MacOS/SoloLog' '/Applications/SoloLog.app/Contents/Resources/mcp/sololog-mcp.mjs'",
    );
    expect(result.available).toBe(false);
  });

  it("C-8 通用的写法：mcpServers 一段，路径原样（JSON 里的反斜杠转义）", () => {
    const parsed = JSON.parse(mcpCommandOf(WINDOWS, "win32").json) as unknown;
    expect(parsed).toEqual({ mcpServers: { sololog: { command: WINDOWS.command, args: [WINDOWS.script], env: { ELECTRON_RUN_AS_NODE: "1" } } } });
  });

  it("C-8 应用用的不是安装版默认的数据目录（开发模式）时，每种写法里都带上 SOLOLOG_DATA_DIR", () => {
    const dataDir = "C:\\Users\\me\\AppData\\Roaming\\SoloLog-dev";
    const result = mcpCommandOf({ ...WINDOWS, dataDir }, "win32");
    expect(result.claudeAdd).toContain(`--env ELECTRON_RUN_AS_NODE=1 --env "SOLOLOG_DATA_DIR=${dataDir}" --transport stdio`);
    expect(result.codexAdd).toContain(`--env ELECTRON_RUN_AS_NODE=1 --env "SOLOLOG_DATA_DIR=${dataDir}" -- `);
    expect(result.codexToml).toContain(`env = { ELECTRON_RUN_AS_NODE = '1', SOLOLOG_DATA_DIR = '${dataDir}' }`);
    expect(result.dshYaml).toContain(`          SOLOLOG_DATA_DIR: '${dataDir}'`);
    expect((JSON.parse(result.json) as { mcpServers: { sololog: { env: unknown } } }).mcpServers.sololog.env).toEqual({
      ELECTRON_RUN_AS_NODE: "1",
      SOLOLOG_DATA_DIR: dataDir,
    });
    expect(result.warnings.join("")).toContain("SOLOLOG_DATA_DIR");
    expect(mcpCommandOf(WINDOWS, "win32").warnings).toEqual([]);
  });

  it("C-8 应用的数据目录和安装版默认的一样时不告诉 MCP；不一样（开发模式）时告诉；Windows、macOS 上不分大小写", () => {
    const installed = "C:\\Users\\me\\AppData\\Roaming\\SoloLog";
    expect(dataDirForMcp(installed, installed, "win32")).toBeUndefined();
    expect(dataDirForMcp("c:\\users\\ME\\AppData\\Roaming\\SoloLog", installed, "win32")).toBeUndefined();
    expect(dataDirForMcp(`${installed}-dev`, installed, "win32")).toBe(`${installed}-dev`);
    expect(dataDirForMcp("/home/me/.config/soloLog", "/home/me/.config/SoloLog", "linux")).toBe("/home/me/.config/soloLog");
  });

  it("C-8 Windows 的路径里有 $、反引号、% 时提示改用配置文件的写法（PowerShell、cmd 会展开）", () => {
    for (const command of ["C:\\Apps\\a$env\\SoloLog.exe", "C:\\Apps\\x`y\\SoloLog.exe", "C:\\Apps\\%HOME%\\SoloLog.exe"]) {
      expect(mcpCommandOf({ ...WINDOWS, command }, "win32").warnings[0]).toContain("请用配置文件的写法");
    }
    // macOS 用单引号，不用提示
    expect(mcpCommandOf({ ...MAC, command: "/Apps/a$b/SoloLog" }, "darwin").warnings).toEqual([]);
  });

  it("C-8 单引号里的单引号写成 '\\''，交给 sh 后原样还原", () => {
    const value = "/Users/o'brien/My Apps/$HOME/!x";
    expect(quoteArg(value, "darwin")).toBe("'/Users/o'\\''brien/My Apps/$HOME/!x'");
    const shell = spawnSync("sh", ["-c", `printf %s ${quoteArg(value, "darwin")}`], { encoding: "utf8" });
    if (shell.error) {
      return; // 这台电脑上没有 sh
    }
    expect(shell.stdout).toBe(value);
  });
});
