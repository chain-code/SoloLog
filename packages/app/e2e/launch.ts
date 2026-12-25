import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";

const appRoot = path.resolve(import.meta.dirname, "..");

/** 1×1 的 PNG */
const DOT_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const FIXTURE: Record<string, string | Buffer> = {
  "_index.md": "---\ntitle: Home\n---\n\n测试首页的正文\n",
  "docs/示例 demo/_index.md": "---\ntitle: 示例目录\nweight: 1\nbookFlatSection: true\n---\n",
  "docs/示例 demo/rich.md": [
    "---",
    "title: 图片与图表",
    "weight: 1",
    "---",
    "",
    "开头的段落。",
    "",
    "## 第一节 图片",
    "",
    "![小圆点](assets/dot.png)",
    "",
    "## 第二节 图表",
    "",
    "```mermaid",
    "graph TD",
    "  A[开始] --> B[结束]",
    "```",
    "",
    "### 2.1 代码",
    "",
    "```go",
    'package main\n\nfunc main() { println("hi") }',
    "```",
    "",
    "## 第三节 公式与链接",
    "",
    "$$",
    "E = mc^2",
    "$$",
    "",
    "[另一篇](other.md) · [另一篇的小节](other.md#另一篇的小节) · [外部网站](https://example.com/)",
    "",
  ].join("\n"),
  "docs/示例 demo/other.md": "---\ntitle: 另一篇文章\nweight: 2\n---\n\n## 另一篇的小节\n\n这是另一篇。\n",
  "docs/示例 demo/assets/dot.png": DOT_PNG,
  "docs/示例 demo/long.md": [
    "---",
    "title: 长文章",
    "weight: 3",
    "---",
    "",
    ...Array.from({ length: 30 }, (_, index) => [
      `## 第 ${index + 1} 节`,
      "",
      ...Array.from({ length: 6 }, () => "这一段是填充的正文，用来把文章撑长，好测大纲的滚动和高亮。"),
      "",
    ]).flat(),
  ].join("\n"),
  "docs/secret.md": "---\ntitle: 私有笔记\ndraft: true\n---\n\n只给自己看。\n",
  "docs/about/_index.md": "---\ntitle: 关于\nspecial: true\nweight: 9\n---\n\n联系方式\n",
  "docs/second/_index.md": "---\ntitle: 第二个目录\nweight: 5\n---\n",
  "docs/second/note.md": "---\ntitle: 第二个目录里的笔记\n---\n\n笔记正文\n",
};

/** 内容仓库里某个文件的现在的内容 */
export function readVaultFile(vault: string, relative: string): string {
  return readFileSync(path.join(vault, ...relative.split("/")), "utf8");
}

/** 在应用外面改仓库里的文件（K-3） */
export function writeVaultFile(vault: string, relative: string, content: string): void {
  writeFileSync(path.join(vault, ...relative.split("/")), content);
}

export interface Launched {
  app: ElectronApplication;
  window: Page;
  errors: string[];
}

/** 在临时目录里建一个内容仓库，返回它的路径 */
export function makeFixtureVault(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-vault-"));
  for (const [relative, content] of Object.entries(FIXTURE)) {
    const file = path.join(root, ...relative.split("/"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return root;
}

/** 新建一个数据目录；给了内容仓库就预先写好设置，extra 是另外的设置项（部署仓库、Hugo 工程等） */
export function makeDataDir(vaultPath?: string, extra: Record<string, unknown> = {}): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sololog-e2e-data-"));
  if (vaultPath) {
    writeFileSync(path.join(dir, "settings.json"), JSON.stringify({ vaultPath, ...extra }));
  }
  return dir;
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * 启动构建产物；记下界面里的报错（含 CSP 拦截）。env 是另外的环境变量（AI 的假工具：fakeAi.ts 的 env；假 OSS：fakeOss.ts）。
 * 不给时 AI 工具、图床、PicGo 的配置都指到不存在的地方：测试里不会拉起这台电脑上真的 claude、codex、dsh，
 * 不连真的 OSS，也不读真的 PicGo 配置
 */
export async function launch(dataDir: string, env: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    args: [path.join(appRoot, "out", "main", "index.js")],
    cwd: appRoot,
    env: {
      ...process.env,
      SOLOLOG_DATA_DIR: dataDir,
      CODEX_HOME: path.join(dataDir,"test-codex"),
      CLAUDE_CONFIG_DIR: path.join(dataDir,"test-claude"),
      DSH_HOME: path.join(dataDir,"test-dsh"),
      SOLOLOG_AI_TOOL_PATH: path.join(dataDir, "没有 AI 工具.cmd"),
      SOLOLOG_OSS_ENDPOINT: "http://127.0.0.1:1",
      SOLOLOG_PICGO_CONFIG: path.join(dataDir, "没有 PicGo.json"),
      ...env,
      SOLOLOG_E2E: "1",
    },
  });
  const window = await app.firstWindow();
  const errors: string[] = [];
  window.on("console", (message) => {
    if (message.type() === "error") {
      errors.push(message.text());
    }
  });
  window.on("pageerror", (error) => errors.push(error.message));
  await window.waitForLoadState("domcontentloaded");
  return { app, window, errors };
}
