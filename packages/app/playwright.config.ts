import { defineConfig } from "@playwright/test";

/** 端到端冒烟测试（docs/architecture.md 第 12 节）：先 electron-vite build，再用 Playwright 启动构建产物 */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  reporter: "list",
  outputDir: "test-results",
});
