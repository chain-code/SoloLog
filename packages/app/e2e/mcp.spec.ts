import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, test } from "@playwright/test";
import { makeRepo } from "./git.ts";
import { launch, makeDataDir, makeFixtureVault, readVaultFile, removeDir } from "./launch.ts";
import { articleTitle, exact, openSettings, treeItem } from "./ui.ts";

const mcpRoot = path.resolve(import.meta.dirname, "../../mcp");
const bundle = path.join(mcpRoot, "dist", "sololog-mcp.mjs");
const dirs: string[] = [];

test.beforeAll(() => {
  // 打一次 MCP 的单文件（esbuild，一秒左右）：安装包里就是用应用的程序跑它
  const result = spawnSync(process.execPath, [path.join(mcpRoot, "build.mjs")], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
});

test.afterAll(() => {
  dirs.splice(0).forEach(removeDir);
});

function text(result: { content: unknown }): string {
  return (result.content as Array<{ text?: string }>).map((item) => item.text ?? "").join("\n");
}

/** 没有某几个环境变量的 process.env（照页面上的写法起 MCP 时，不能借测试进程自己的） */
function envWithout(...keys: string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined && !keys.includes(entry[0])));
}

test("C-8 设置的「MCP 服务」页：Claude Code、Codex、DeepSeek Harness 和通用的写法、一键复制；照通用的写法起 MCP，读的是应用正在用的仓库（M5 核查）", async () => {
  const vault = makeFixtureVault();
  const dataDir = makeDataDir(vault);
  dirs.push(vault, dataDir);
  const { app, window, errors } = await launch(dataDir);
  try {
    const dialog = await openSettings(window);
    await dialog.getByRole("menuitem", { name: "MCP 服务" }).click();
    const executable = await app.evaluate(() => process.execPath);
    await expect(dialog.locator(".mcp-pane h4")).toHaveText(["Claude Code", "Codex", "DeepSeek Harness", "别的工具", "可选的参数"]);
    const snippet = (key: string) => dialog.locator(`.code-box:has([data-copy="${key}"]) pre.code`);
    const line = snippet("claude");
    await expect(line).toContainText("claude mcp add --env ELECTRON_RUN_AS_NODE=1 --env ");
    await expect(line).toContainText("--transport stdio --scope user sololog -- ");
    await expect(line).toContainText(executable);
    await expect(line).toContainText("sololog-mcp.mjs");
    await dialog.locator('[data-copy="claude"]').click();
    await expect(dialog.locator('[data-copy="claude"]')).toContainText("已复制");
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    expect(copied).toBe(await line.textContent());
    await expect(snippet("codex")).toContainText("codex mcp add sololog --env ELECTRON_RUN_AS_NODE=1 --env ");
    await expect(snippet("codex-toml")).toContainText("[mcp_servers.sololog]");
    await expect(snippet("dsh")).toContainText("- id: mcp-manager");
    // 复制出来的是多行的原文，缩进都在
    await dialog.locator('[data-copy="dsh"]').click();
    await expect(dialog.locator('[data-copy="dsh"]')).toContainText("已复制");
    const yaml = (await app.evaluate(({ clipboard }) => clipboard.readText())).replace(/\r\n/g, "\n");
    expect(yaml).toBe(await snippet("dsh").textContent());
    expect(yaml).toContain("\n      sololog:\n        transport: stdio\n");
    // 测试里的应用用的是临时的数据目录（SOLOLOG_DATA_DIR），不是安装版默认的：页面上说明，配置里带上
    await expect(dialog.locator(".el-alert", { hasText: "SOLOLOG_DATA_DIR" })).toBeVisible();
    const json = JSON.parse((await snippet("json").textContent()) ?? "") as {
      mcpServers: { sololog: { command: string; args: string[]; env: Record<string, string> } };
    };
    const server = json.mcpServers.sololog;
    expect(server).toMatchObject({ command: executable, env: { ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: dataDir } });
    // 照这份配置起 MCP（环境变量只用配置里的这两个）：打开的是应用设置里的那个仓库
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...envWithout("SOLOLOG_DATA_DIR", "ELECTRON_RUN_AS_NODE"), ...server.env },
      stderr: "pipe",
    });
    const client = new Client({ name: "sololog-e2e", version: "1.0.0" });
    await client.connect(transport);
    try {
      expect(text(await client.callTool({ name: "list_tree", arguments: {} }))).toContain("示例 demo/ — 示例目录");
    } finally {
      await client.close();
    }
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("M-5 应用开着时，AI 工具经 MCP 改的文章自动刷新，新建的出现在目录树里；改动都在「未上传的改动」里", async () => {
  const vault = makeFixtureVault();
  const remote = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-remote-"));
  dirs.push(vault, remote);
  makeRepo(vault, remote);
  const dataDir = makeDataDir(vault);
  dirs.push(dataDir);
  const { app, window, errors } = await launch(dataDir);
  // 和安装版一样：应用自己的程序以 Node 方式跑单文件；数据目录和应用的一样，不给 --vault，用应用设置里的内容仓库
  const executable = await app.evaluate(() => process.execPath);
  const transport = new StdioClientTransport({
    command: executable,
    args: [bundle],
    env: { ...(process.env as Record<string, string>), ELECTRON_RUN_AS_NODE: "1", SOLOLOG_DATA_DIR: dataDir },
    stderr: "pipe",
  });
  const client = new Client({ name: "sololog-e2e", version: "1.0.0" });
  try {
    await treeItem(window, "另一篇文章").click();
    await expect(articleTitle(window)).toHaveText("另一篇文章");
    await client.connect(transport);

    // 改正在看的这篇：带上读到的版本号
    const read = text(await client.callTool({ name: "read_note", arguments: { path: "示例 demo/other.md" } }));
    const version = /版本号：(\S+)/.exec(read)?.[1] ?? "";
    const updated = await client.callTool({
      name: "update_note",
      arguments: { path: "示例 demo/other.md", version, body: "\n## 另一篇的小节\n\n外部工具改过的正文。\n" },
    });
    expect(updated.isError, text(updated)).not.toBe(true);
    await expect(window.locator(".message-bar")).toContainText("文章已在外部更新，已重新载入");
    await expect(window.locator(".reader")).toContainText("外部工具改过的正文。");

    // 拿旧版本号再改：拒绝
    const stale = await client.callTool({ name: "update_note", arguments: { path: "示例 demo/other.md", version, title: "不会写进去" } });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toContain("版本号已变");

    // 新建：出现在目录树里，默认私有
    const created = await client.callTool({
      name: "create_note",
      arguments: { dir: "示例 demo", title: "外部工具写的", body: "从 Claude Code 来的笔记。\n" },
    });
    expect(text(created)).toContain("已新建：示例 demo/外部工具写的.md");
    await expect(treeItem(window, "外部工具写的")).toBeVisible();
    expect(readVaultFile(vault, "docs/示例 demo/外部工具写的.md")).toContain("draft: true");

    // 「未上传的改动」里能看到这两处
    await window.getByRole("button", { name: "上传", exact: true }).click();
    const panel = window.getByRole("dialog", { name: "上传" });
    await expect(panel.locator(".changes-title")).toHaveText(exact("未上传的改动（2 个）"));
    await expect(panel.locator(".entry", { hasText: "docs/示例 demo/other.md" })).toContainText("修改");
    await expect(panel.locator(".entry", { hasText: "docs/示例 demo/外部工具写的.md" })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await client.close();
    await app.close();
  }
});
