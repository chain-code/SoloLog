import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "core",
          root: "./packages/core",
          include: ["test/**/*.test.ts"],
          environment: "node",
          // 不少测试要起 git、子进程：整体一起跑时机器忙，Windows 上的 git 几步加起来会超过默认的 5 秒（真卡死照样会报）
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: "mcp",
          root: "./packages/mcp",
          include: ["test/**/*.test.ts"],
          environment: "node",
          // 有的测试要先写几百个文件、起子进程：整体一起跑时机器忙会超过默认的 5 秒
          testTimeout: 30_000,
        },
      },
      {
        test: {
          name: "app",
          root: "./packages/app",
          include: ["test/**/*.test.ts"],
          environment: "node",
        },
      },
    ],
  },
});
