// 打安装包：先构建，再交给 electron-builder，打好拷到仓库根目录的「安装包」文件夹，里面只有最新的一份（docs/architecture.md 11.3 节）。
// 用法：npm run pack:win（在 Windows 上）、npm run pack:mac（在 Mac 上）
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

const mac = process.argv.includes("--mac");
const app = path.resolve(import.meta.dirname, "..");
const release = path.join(app, "release");
const target = path.resolve(app, "..", "..", "安装包");
const { version } = JSON.parse(readFileSync(path.join(app, "package.json"), "utf8"));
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

function remove(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.error(`删不掉 ${dir}（${error.code}）：里面的 SoloLog 可能正开着，关掉再打一次`);
    process.exit(1);
  }
}

// 旧的安装包不留着
remove(release);
// MCP 服务打成单文件，electron-builder 把它放进 resources/mcp/（M-1）
run("npm run build -w @sololog/mcp");
// WEB-01 同开发态组装离线主题，打包不运行 Hugo 或部署。
run("npm run build");
// --publish never：GitHub Actions 上推标签时 electron-builder 默认要自己发到 GitHub，发布由 release.yml 做
run(`electron-builder ${mac ? "--mac dmg --arm64" : "--win nsis --x64"} --publish never`);
const resources = mac ? "mac-arm64/SoloLog.app/Contents/Resources" : "win-unpacked/resources";
run(`node ../../scripts/check-site.mjs release/${resources}`);

// 打好了才换掉「安装包」里的：安装包，加上免安装的程序（win-unpacked 整个目录，exe 离不开同目录的文件；macOS 的程序在 dmg 里）
remove(target);
mkdirSync(target, { recursive: true });
for (const name of readdirSync(release)) {
  const unpacked = /^(.+)-unpacked$/.exec(name);
  if (/\.(exe|dmg)$/.test(name)) {
    copyFileSync(path.join(release, name), path.join(target, name));
  } else if (unpacked) {
    cpSync(path.join(release, name), path.join(target, `SoloLog-${version}-${unpacked[1]}-免安装`), { recursive: true });
  }
}
console.log(`安装包：${target}`);
