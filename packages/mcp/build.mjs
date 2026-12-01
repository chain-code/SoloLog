// 把 MCP 服务打成一个文件 dist/sololog-mcp.mjs（docs/architecture.md 第 8 节）：依赖都打进去，
// 安装包里用应用自己的程序以 Node 方式跑它（ELECTRON_RUN_AS_NODE=1），所以目标是 Electron 45 里的 Node 24
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

const result = await build({
  entryPoints: [fileURLToPath(new URL("./src/main.ts", import.meta.url))],
  outfile: fileURLToPath(new URL("./dist/sololog-mcp.mjs", import.meta.url)),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // 打进来的 CommonJS 依赖里有 require(内置模块)：ESM 里没有 require，给一个
  banner: { js: "import { createRequire as __sololog_createRequire } from 'node:module'; const require = __sololog_createRequire(import.meta.url);" },
  legalComments: "none",
  logLevel: "warning",
  metafile: true,
});

// MCP 不用 AI、不传图（docs/architecture.md 1.6、3.7、7.1 节）：AI 服务、图床服务由应用注入，不该被打进来；
// 打进来了说明主入口又引入了它们的代码（ai/ 下只有不注入时用的 backend.ts 可以在）。图床用的 ali-oss 也不该在
const leaked = Object.keys(result.metafile.inputs).filter(
  (file) => /src[\\/]ai[\\/](?!backend\.ts$)/.test(file) || /src[\\/]images[\\/]/.test(file) || /node_modules[\\/]ali-oss[\\/]/.test(file),
);
if (leaked.length > 0) {
  throw new Error(`MCP 的单文件里不应该有 AI、图床的代码：\n${leaked.slice(0, 10).join("\n")}`);
}
