/**
 * 依赖方向的检查（docs/architecture.md 1.6 节）。`npm run depcruise`，也包含在 `npm run check` 里。
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      comment: "循环依赖是错误",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "contract-is-pure",
      comment: "core/contract 只放纯代码，只能引用 zod 和 filenamify（界面也用，都是纯 JS）",
      severity: "error",
      from: { path: "^packages/core/src/contract/" },
      to: {
        pathNot: ["^packages/core/src/contract/", "node_modules/zod/", "node_modules/filenamify/"],
      },
    },
    {
      name: "core-not-electron",
      comment: "core 不引用 electron、app、mcp",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: ["^packages/app/", "^packages/mcp/", "node_modules/electron/"] },
    },
    {
      name: "renderer-only-contract",
      comment: "界面只能引用 core/contract",
      severity: "error",
      from: { path: "^packages/app/src/renderer/" },
      to: { path: "^packages/core/src/", pathNot: "^packages/core/src/contract/" },
    },
    {
      name: "renderer-not-main",
      comment: "界面只能引主进程路由的类型（tRPC 的 AppRouter），不能引主进程的代码",
      severity: "error",
      from: { path: "^packages/app/src/renderer/" },
      to: { path: "^packages/app/src/main/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "renderer-no-node",
      comment: "界面不引用 Node 内置模块和 electron",
      severity: "error",
      from: { path: "^packages/app/src/renderer/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "renderer-no-electron",
      severity: "error",
      from: { path: "^packages/app/src/renderer/" },
      to: { path: "node_modules/electron/" },
    },
    {
      name: "preload-thin",
      comment: "预加载只引用 electron、electron-trpc 的预加载部分和 core/contract 的类型",
      severity: "error",
      from: { path: "^packages/app/src/preload/" },
      to: {
        pathNot: [
          "^packages/app/src/preload/",
          "^packages/core/src/contract/",
          "node_modules/electron/",
          "node_modules/electron-trpc/",
        ],
      },
    },
    {
      name: "mcp-only-core",
      comment: "mcp 只引用 core 和 MCP SDK，不引用 app、electron（它在应用的程序里以 Node 方式跑）",
      severity: "error",
      from: { path: "^packages/mcp/" },
      to: { path: ["^packages/app/", "node_modules/electron/"] },
    },
    {
      name: "features-isolated",
      comment:
        "界面的功能目录之间不互相引用（docs/architecture.md 1.4 节）：一个功能要用另一个功能的东西，经命令登记、共用的 store，或者挪到 shell/、components/",
      severity: "error",
      from: { path: "^packages/app/src/renderer/features/([^/]+)/" },
      to: { path: "^packages/app/src/renderer/features/", pathNot: "^packages/app/src/renderer/features/$1/" },
    },
    {
      name: "ai-service-injected",
      comment:
        "AI 服务（拉起 AI 工具）由应用注入 createCore：core 里 ai/ 以外的代码只能引它的类型（不注入时用的 backend.ts 除外），运行时只经 @sololog/core/ai 引入，MCP 的单文件里就没有它（docs/architecture.md 1.6、7.1 节）",
      severity: "error",
      from: { path: "^packages/(core/src|mcp/src)/", pathNot: "^packages/core/src/ai/" },
      to: { path: "^packages/core/src/ai/", pathNot: "^packages/core/src/ai/backend\\.ts$", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "image-service-injected",
      comment:
        "图床服务（ali-oss）由应用注入 createCore：core 里 images/ 以外的代码只能引它的类型，运行时只经 @sololog/core/images 引入，MCP 的单文件里就没有它和 ali-oss（docs/architecture.md 1.6、3.7 节）",
      severity: "error",
      from: { path: "^packages/(core/src|mcp/src)/", pathNot: "^packages/core/src/images/" },
      to: { path: ["^packages/core/src/images/", "node_modules/ali-oss/"], dependencyTypesNot: ["type-only"] },
    },
    {
      name: "main-not-renderer",
      comment: "主进程不引用界面的源码",
      severity: "error",
      from: { path: "^packages/app/src/main/" },
      to: { path: "^packages/app/src/renderer/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: ["/out/", "/dist/", "/release/", "/test-results/", "^legacy/"] },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    moduleSystems: ["es6", "cjs"],
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      extensions: [".ts", ".vue", ".js", ".mjs", ".cjs", ".json"],
    },
  },
};
