// 打安装包：先构建，再交给 electron-builder（docs/architecture.md 11.3 节）。
// 用法：npm run pack:win（在 Windows 上）、npm run pack:mac（在 Mac 上）
import { spawnSync } from "node:child_process";

const mac = process.argv.includes("--mac");
const env = { ...process.env };
// NSIS、winCodeSign 等打包工具默认从 GitHub 下载，国内换成镜像；已经设置了就不动
env.ELECTRON_BUILDER_BINARIES_MIRROR ??= "https://npmmirror.com/mirrors/electron-builder-binaries/";

function run(command) {
  console.log(`$ ${command}`);
  const result = spawnSync(command, { stdio: "inherit", env, shell: true });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

// MCP 服务打成单文件，electron-builder 把它放进 resources/mcp/（M-1）
run("npm run build -w @sololog/mcp");
run("electron-vite build");
run(mac ? "electron-builder --mac dmg --arm64" : "electron-builder --win nsis --x64");
