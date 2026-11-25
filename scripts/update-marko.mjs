// 在 ../Marko 里构建并打包，替换 vendor/ 里的包和 packages/app 的依赖版本（docs/architecture.md 11.4 节）。
// 用法：npm run marko:update（Marko 不在同级目录时，用环境变量 MARKO_DIR 指定）
import { execSync } from "node:child_process";
import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const markoDir = path.resolve(process.env.MARKO_DIR ?? path.join(root, "..", "Marko"));
const vendorDir = path.join(root, "vendor");
const appPackageFile = path.join(root, "packages", "app", "package.json");

function run(command, cwd) {
  console.log(`$ ${command}  (${cwd})`);
  return execSync(command, { cwd, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" });
}

if (!existsSync(path.join(markoDir, "package.json"))) {
  console.error(`找不到 Marko：${markoDir}。用环境变量 MARKO_DIR 指定它的位置。`);
  process.exit(1);
}

const dirty = run("git status --porcelain", markoDir).trim();
if (dirty) {
  console.warn("注意：Marko 仓库有未提交的改动，打出来的包会包含它们。");
}
const commit = run("git rev-parse --short HEAD", markoDir).trim();

await fs.mkdir(vendorDir, { recursive: true });
// npm pack 会先跑 Marko 的 prepare（npm run build:lib）
const output = run(`npm pack --pack-destination "${vendorDir}"`, markoDir);
const tarball = output.trim().split(/\r?\n/).pop();
if (!tarball || !tarball.endsWith(".tgz")) {
  console.error(`没拿到打包结果：${output}`);
  process.exit(1);
}

for (const name of await fs.readdir(vendorDir)) {
  if (name !== tarball && /^marko-.*\.tgz$/.test(name)) {
    await fs.rm(path.join(vendorDir, name));
  }
}

const appPackage = JSON.parse(await fs.readFile(appPackageFile, "utf8"));
appPackage.devDependencies["marko-editor"] = `file:../../vendor/${tarball}`;
// 界面的插件、浮出的菜单和 Marko 要用同一份 Tiptap / ProseMirror（11.4 节），Tiptap 的包之间又按确切的版本号互相依赖：
// 界面用的几个 Tiptap 包都写成 Marko 装着的那个版本（它构建、测试用的就是这个），npm 才只装一份
const markoPackage = JSON.parse(await fs.readFile(path.join(markoDir, "package.json"), "utf8"));
for (const name of ["@tiptap/core", "@tiptap/pm"]) {
  if (!markoPackage.dependencies?.[name]) {
    console.error(`Marko 不再依赖 ${name}：按 docs/architecture.md 11.4 节检查界面装在编辑器上的插件、AI 写作的选区和浮出的菜单`);
    process.exit(1);
  }
}
const markoTiptap = path.join(markoDir, "node_modules", "@tiptap", "core", "package.json");
if (!existsSync(markoTiptap)) {
  console.error(`Marko 里没装 @tiptap/core：先在 ${markoDir} 里 npm install`);
  process.exit(1);
}
const tiptapVersion = JSON.parse(await fs.readFile(markoTiptap, "utf8")).version;
for (const name of ["@tiptap/core", "@tiptap/pm", "@tiptap/vue-3", "@tiptap/extension-bubble-menu"]) {
  appPackage.devDependencies[name] = tiptapVersion;
}
await fs.writeFile(appPackageFile, `${JSON.stringify(appPackage, null, 2)}\n`);

run("npm install", root);
run("node scripts/check-editor-deps.mjs", root);
console.log(`Marko 已更新：vendor/${tarball}（Marko 提交 ${commit}）`);
