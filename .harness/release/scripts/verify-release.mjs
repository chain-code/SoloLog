// 核对 GitHub Release（.harness/release/SKILL.md）：不是草稿、不是预发布；两个平台的安装包、校验文件、LICENSE 都在、都传完了；
// .sha256 是「64 位十六进制 *文件名」；正文和 .github/release-notes/<版本>.md 一致；releases/latest 指向这个版本。
// 用公开的 API 和下载地址（设了 GITHUB_TOKEN 就带上）。--hash 时再下载安装包核对 sha256（约 250 MB）
// 用法：node .harness/release/scripts/verify-release.mjs <版本> [--hash]
// 有问题时退出码为 1
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const REPO = "chain-code/SoloLog";

const version = process.argv[2];
const hashing = process.argv.includes("--hash");
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error("用法：node .harness/release/scripts/verify-release.mjs <版本，如 1.0.0> [--hash]");
  process.exit(2);
}

const auth = process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {};
const headers = { "User-Agent": "sololog-release-check", Accept: "application/vnd.github+json", ...auth };

async function getJson(path) {
  const response = await fetch(`https://api.github.com/repos/${REPO}${path}`, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${response.status} ${path}`);
  return response.json();
}
async function download(asset) {
  const response = await fetch(asset.browser_download_url, { headers: { "User-Agent": "sololog-release-check", ...auth } });
  if (!response.ok) throw new Error(`${response.status} ${asset.name}`);
  return Buffer.from(await response.arrayBuffer());
}

const release = await getJson(`/releases/tags/${version}`);
if (!release) {
  console.error(`${version} 还没有 Release（发布流程没跑完，或者 publish 没跑）`);
  process.exit(1);
}
const problems = [];
console.log(`${release.name}：draft=${release.draft} prerelease=${release.prerelease} published=${release.published_at}`);
console.log(release.html_url);
if (release.draft || release.prerelease) problems.push("Release 是草稿或预发布");
const assets = new Map(release.assets.map((asset) => [asset.name, asset]));
for (const asset of release.assets) console.log(`  ${asset.name.padEnd(42)} ${String(asset.size).padStart(11)}  ${asset.state}`);

const installers = [`SoloLog-${version}-win-x64-setup.exe`, `SoloLog-${version}-mac-arm64.dmg`];
for (const name of [...installers, ...installers.map((name) => `${name}.sha256`), "LICENSE"]) {
  if (!assets.has(name)) problems.push(`缺少 ${name}`);
}
for (const asset of release.assets) if (asset.state !== "uploaded") problems.push(`${asset.name} 没传完（${asset.state}）`);

// 校验文件的格式；--hash 时再对内容
console.log("");
for (const name of installers) {
  const asset = assets.get(name);
  const checksum = assets.get(`${name}.sha256`);
  if (!asset || !checksum) continue;
  const line = (await download(checksum)).toString("utf8").trim();
  const [hex, ...rest] = line.split(" ");
  if (!(/^[0-9a-f]{64}$/.test(hex) && rest.join(" ") === `*${name}`)) problems.push(`${name}.sha256 的格式不对：${line}`);
  if (!hashing) {
    console.log(`  ${name}：校验文件格式${problems.some((problem) => problem.startsWith(`${name}.sha256`)) ? "不对" : "对"}`);
    continue;
  }
  const sha256 = createHash("sha256").update(await download(asset)).digest("hex");
  console.log(`  ${name}：sha256 ${hex === sha256 ? "一致" : "不一致"}`);
  if (hex !== sha256) problems.push(`${name}.sha256 和文件不一致`);
}

// 正文就是仓库里的发布说明
const notes = new URL(`../../../.github/release-notes/${version}.md`, import.meta.url);
const normalize = (text) => text.replace(/\r\n/g, "\n").trim();
if (!existsSync(notes)) problems.push(`仓库里没有 .github/release-notes/${version}.md`);
else if (normalize(release.body ?? "") !== normalize(readFileSync(notes, "utf8"))) problems.push("Release 的正文和 .github/release-notes 里的不一致");

const latest = await getJson("/releases/latest");
console.log(`\nreleases/latest → ${latest?.tag_name}`);
if (latest?.tag_name !== version) problems.push(`releases/latest 指向 ${latest?.tag_name}`);

if (problems.length) {
  console.log(`\n问题：\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log("\n全部核对通过");
