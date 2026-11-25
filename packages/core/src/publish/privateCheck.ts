import { readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { AppError } from "../contract/errors.ts";
import type { PrivateCheckResult, PrivateFinding, PrivateFindingFile } from "../contract/jobs.ts";
import { isInsideRoot } from "../vault/paths.ts";

/** hugo list all 列出的一个页面 */
export interface HugoPage {
  /** 内容文件，相对 Hugo 工程，用 / 分隔 */
  path: string;
  title: string;
  /** 页面地址（完整的网址） */
  permalink: string;
  draft: boolean;
  kind: string;
}

/** 私有的页面：自己是草稿，或者在私有目录（目录页是草稿）里面 */
export interface PrivatePage extends HugoPage {
  reason: "draft" | "section";
}

/** pflag 认作「真」的写法 */
const TRUE_VALUES = new Set(["1", "t", "T", "TRUE", "true", "True"]);
/** Hugo 里要跟一个值的短参数（-d public、-b https://…）：合写时它后面的字母都是值，不是参数 */
const VALUE_SHORT_FLAGS = new Set(["b", "c", "d", "e", "l", "s", "t", "p"]);

/**
 * P-5 第 1 条：构建命令会不会把草稿也构建进去。按 pflag 的规则认：`-D`、`-D=true`、合写的短参数（`-DF`、`-vD`）、
 * `--buildDrafts`、`--buildDrafts=t`；`-dDocs` 里的 D 是 -d 的值，不算。
 */
export function buildsDrafts(argv: readonly string[]): boolean {
  for (const token of argv.slice(1)) {
    if (token.startsWith("--")) {
      const [name, value] = token.split("=", 2) as [string, string | undefined];
      if (name === "--buildDrafts" && (value === undefined || TRUE_VALUES.has(value))) {
        return true;
      }
      continue;
    }
    if (!token.startsWith("-") || token.length < 2) {
      continue;
    }
    const body = token.slice(1);
    for (let index = 0; index < body.length; index += 1) {
      const letter = body[index] ?? "";
      if (letter === "D") {
        if (body[index + 1] === "=") {
          if (TRUE_VALUES.has(body.slice(index + 2))) {
            return true;
          }
          break;
        }
        return true;
      }
      if (VALUE_SHORT_FLAGS.has(letter) || letter === "=") {
        break;
      }
    }
  }
  return false;
}

/** 私有检查用哪个 hugo：构建命令本身就是 hugo（可能带路径）就用它，否则用 PATH 里的 hugo */
export function hugoProgram(buildArgv: readonly string[]): string {
  const program = buildArgv[0];
  return program && /^hugo(\.(exe|cmd|bat))?$/i.test(path.basename(program)) ? program : "hugo";
}

/** 构建命令里决定 Hugo 读哪份配置、哪个内容目录、站点地址的参数；list、config 也要带上，才和构建看到的一样 */
const FORWARDED_FLAGS = new Set([
  "-s",
  "--source",
  "--config",
  "--configDir",
  "-c",
  "--contentDir",
  "-e",
  "--environment",
  "--themesDir",
  "-b",
  "--baseURL",
]);

/** 构建命令是 hugo 时，带上它的 FORWARDED_FLAGS */
function forwardedArgs(buildArgv: readonly string[]): string[] {
  if (hugoProgram(buildArgv) !== buildArgv[0]) {
    return [];
  }
  const forwarded: string[] = [];
  const rest = buildArgv.slice(1);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] ?? "";
    const equals = token.indexOf("=");
    const flag = equals > 0 ? token.slice(0, equals) : token;
    if (!FORWARDED_FLAGS.has(flag)) {
      continue;
    }
    if (equals > 0) {
      forwarded.push(token);
    } else if (rest[index + 1] !== undefined) {
      forwarded.push(token, rest[index + 1] ?? "");
      index += 1;
    }
  }
  return forwarded;
}

/** hugo list all 的参数（列出全部页面，含草稿和私有目录里的） */
export function listArgs(buildArgv: readonly string[]): string[] {
  return ["list", "all", ...forwardedArgs(buildArgv)];
}

/** hugo config 的参数（取站点地址 baseURL） */
export function configArgs(buildArgv: readonly string[]): string[] {
  return ["config", "--format", "json", ...forwardedArgs(buildArgv)];
}

/**
 * hugo list all 的输出（CSV，第一行是表头）→ 页面。表头前面有别的行时跳过；看不懂时报错（宁可不发布，也不能漏查）。
 * 没有地址的（不渲染的页面，如 build.render: never 的目录页）也留着：认私有目录时要用。
 */
export function parsePages(output: string): HugoPage[] {
  const text = output.replace(/^\uFEFF/, "");
  const start = text.search(/^path,/m);
  if (start < 0) {
    if (!text.trim()) {
      return [];
    }
    throw new AppError("internal", "看不懂 hugo list all 的输出：没有找到表头");
  }
  const body = text.slice(start);
  const header = body.slice(0, body.search(/\r?\n|$/)).split(",");
  for (const column of ["permalink", "draft"]) {
    if (!header.includes(column)) {
      throw new AppError("internal", `hugo list all 的输出里没有 ${column} 一列，可能是 Hugo 版本太旧`);
    }
  }
  const rows = parse(body, { columns: true, skip_empty_lines: true, relax_column_count: true }) as Array<Record<string, string | undefined>>;
  return rows
    .map((row) => ({
      path: (row.path ?? "").replace(/\\/g, "/"),
      title: row.title || row.path || "",
      permalink: row.permalink ?? "",
      draft: (row.draft ?? "").trim().toLowerCase() === "true",
      kind: row.kind ?? "",
    }))
    .filter((row) => row.path || row.permalink);
}

/**
 * 私有的页面（P-5）：自己是草稿；或者在私有目录里（目录页是草稿，Hugo 照样发布它下面没写 draft 的文章）。
 * 目录页是 _index.md，也可能是 _index.html 这类；不渲染的目录页没有地址，照样算。只返回有地址的页面。
 */
export function privatePages(pages: readonly HugoPage[]): PrivatePage[] {
  const privateDirs = pages
    .filter((page) => page.draft && page.kind !== "home" && /(^|\/)_index\.[^/.]+$/i.test(page.path))
    .map((page) => path.posix.dirname(page.path));
  return pages.flatMap((page): PrivatePage[] => {
    if (!page.permalink) {
      return [];
    }
    if (page.draft) {
      return [{ ...page, reason: "draft" }];
    }
    return privateDirs.some((dir) => page.path.startsWith(`${dir}/`)) ? [{ ...page, reason: "section" }] : [];
  });
}

function asBasePath(url: string | undefined): string {
  const pathname = url ? pathnameOf(url) : null;
  if (!pathname) {
    return "/";
  }
  return pathname.endsWith("/") ? pathname : `${pathname}/`;
}

/**
 * 站点地址的路径部分（GitHub 项目页这种带子路径的站点是 /仓库名/）；Hugo 写文件时不带这一段。
 * 从 hugo config 的 baseURL 取。取不到时只能看首页的地址，这时拿不准：多语言站点的首页是 /zh/，可 Hugo 写文件时
 * 带着 zh/。所以两种都试：[首页地址的路径, "/"]。
 */
export function basePathsOf(configJson: string, pages: readonly HugoPage[] = []): string[] {
  let baseUrl: string | undefined;
  try {
    const config = JSON.parse(configJson) as Record<string, unknown>;
    const key = Object.keys(config).find((name) => name.toLowerCase() === "baseurl");
    baseUrl = key && typeof config[key] === "string" ? (config[key] as string) : undefined;
  } catch {
    baseUrl = undefined;
  }
  if (baseUrl !== undefined) {
    return [asBasePath(baseUrl)];
  }
  const home = asBasePath(pages.find((page) => page.kind === "home")?.permalink);
  return home === "/" ? ["/"] : [home, "/"];
}

function pathnameOf(permalink: string): string | null {
  try {
    // 旧版 Hugo（0.125 以前）地址里的 # 不编码，会被当成锚点截掉
    return new URL(permalink.replace(/#/g, "%23"), "http://localhost/").pathname;
  } catch {
    return null;
  }
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * P-5 第 3 条：页面地址 → 部署仓库里的页面文件（相对部署仓库，/ 分隔）。取地址的路径部分，去掉站点地址的路径（basePath），
 * 解码；以 / 结尾的补 index.html。前提是 Hugo 的输出目录就是部署仓库（docs/architecture.md 5.4 节）。
 */
export function pageFileFor(permalink: string, basePath = "/"): string | null {
  const pathname = pathnameOf(permalink);
  if (pathname === null) {
    return null;
  }
  let local = decoded(pathname);
  const base = decoded(basePath);
  if (base !== "/" && local.startsWith(base)) {
    local = `/${local.slice(base.length)}`;
  }
  const segments = local.split("/").filter(Boolean);
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\"))) {
    return null;
  }
  if (local.endsWith("/") || segments.length === 0) {
    segments.push("index.html");
  }
  return segments.join("/");
}

/** P-5 第 4 条：一篇文章的地址可能的写法：百分号编码的、原样的（搜索数据里是带站点路径的相对地址） */
export function urlForms(permalink: string): string[] {
  const pathname = pathnameOf(permalink);
  if (pathname === null) {
    return [];
  }
  const plain = decoded(pathname);
  return [...new Set([pathname, plain, encodeURI(plain)])];
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&#34;").replace(/'/g, "&#39;");
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 文件里这篇私有文章的地址（带引号，免得 /a/ 匹配到 /a/b/） */
function urlMarkersOf(page: PrivatePage): string[] {
  return [...new Set(urlForms(page.permalink).flatMap((form) => [`"${form}"`, `'${form}'`]))];
}

/**
 * 旧文件里这篇文章的标题（移动、改名以后再设私有时，旧地址的页面只能靠标题认）：页面、RSS 的 <title>（只有标题，
 * 或者「标题 | 站点名」这种），搜索数据的 title 字段。两头都要有边界：「Go」不算「Go 并发」，导航里的同名链接、
 * 搜索数据的 section 也不算。标题太短（一个字）不找。
 */
function titlePatternOf(page: PrivatePage): RegExp | null {
  if ([...page.title].length < 2) {
    return null;
  }
  const forms = [...new Set([page.title, escapeHtml(page.title), JSON.stringify(page.title).slice(1, -1)])].map(escapeRegExp).join("|");
  return new RegExp(`<title>\\s*(?:${forms})\\s*(?:<|[|\\-–—·]\\s)|["']?title["']?\\s*:\\s*["'](?:${forms})["']`);
}

function toPosix(relative: string): string {
  return relative.split(path.sep).join("/");
}

const SEARCH_DATA = /search-data.*\.(json|js)$/i;
const OUTPUT_PAGE = /\.(html?|xml)$/i;

/** 部署仓库里要看的文件：搜索数据（Book 主题的 *search-data*.json、旧版的 .js）、页面和 RSS（.html、.xml）；不看 .git/ */
async function outputFiles(deployRoot: string): Promise<Array<{ relative: string; search: boolean }>> {
  const entries = await readdir(deployRoot, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && (SEARCH_DATA.test(entry.name) || OUTPUT_PAGE.test(entry.name)))
    .map((entry) => ({ relative: toPosix(path.relative(deployRoot, path.join(entry.parentPath, entry.name))), search: SEARCH_DATA.test(entry.name) }))
    .filter((item) => !item.relative.split("/").includes(".git"))
    .sort((a, b) => (a.relative < b.relative ? -1 : 1));
}

export interface PrivateCheckInput {
  deployRoot: string;
  pages: PrivatePage[];
  /** 构建开始的时间：修改时间晚于它的算「这次构建生成的」，早于它的是以前留下的旧文件 */
  builtAfter: number;
  /** 站点地址的路径部分（basePathsOf）；拿不准时有两个，都试 */
  basePaths?: string[];
  /**
   * Hugo 工程的静态文件目录（staticDirsOf）：Hugo 复制静态文件时保留原来的修改时间，它们看起来总是「以前留下的」，
   * 删了下次构建又复制回来。部署仓库里在这些目录里也有的文件不当旧文件读
   */
  staticDirs?: string[];
  checkCancelled?: () => void;
}

/**
 * Hugo 工程的静态文件目录：hugo config 里的 staticDir（可以是几个，相对工程目录；没有就是 static/），
 * 以及各个主题的 static/。Hugo 模块挂进来的不算。
 */
export async function staticDirsOf(hugoRoot: string, configJson = ""): Promise<string[]> {
  let configured: unknown;
  try {
    const config = JSON.parse(configJson) as Record<string, unknown>;
    configured = config[Object.keys(config).find((name) => name.toLowerCase() === "staticdir") ?? ""];
  } catch {
    configured = undefined;
  }
  const own = (Array.isArray(configured) ? configured : [configured]).filter((dir): dir is string => typeof dir === "string" && dir.trim() !== "");
  const themes = await readdir(path.join(hugoRoot, "themes"), { withFileTypes: true }).catch(() => []);
  return [
    ...(own.length > 0 ? own : ["static"]).map((dir) => path.resolve(hugoRoot, dir)),
    ...themes.filter((entry) => entry.isDirectory()).map((entry) => path.join(hugoRoot, "themes", entry.name, "static")),
  ];
}

function quoted(forms: readonly string[]): string[] {
  return [...new Set(forms)].filter((form) => form !== "/").flatMap((form) => [`"${form}"`, `'${form}'`]);
}

/**
 * 按标题认出来的旧文件里，这篇文章原来的地址（带上两边的引号），第二遍拿去别的旧文件里找它：
 * - 旧页面：就是这个文件的地址，xx/index.html → "/<站点路径>xx/"；
 * - 旧 RSS：标题对得上的那一条 <item> 的 <link>；
 * - 旧搜索数据：标题对得上的那条记录的 href。
 * 首页的地址不算（"/" 到处都有）。
 */
function oldUrlMarkers(relative: string, text: string, title: RegExp, basePaths: readonly string[]): string[] {
  if (/\.html?$/i.test(relative)) {
    const local = relative.replace(/(^|\/)index\.html?$/i, "$1");
    return local ? quoted(basePaths.flatMap((base) => [`${base}${local}`, encodeURI(`${base}${local}`)])) : [];
  }
  const blocks = /\.xml$/i.test(relative) ? text.match(/<item>[\s\S]*?<\/item>/g) : text.match(/\{[^{}]*\}/g);
  const links = (blocks ?? [])
    .filter((block) => title.test(block))
    .flatMap((block) => /<link>\s*([^<\s]+)\s*<\/link>/.exec(block)?.[1] ?? /["']href["']\s*:\s*["']([^"']+)["']/.exec(block)?.[1] ?? []);
  return quoted(links.flatMap((link) => urlForms(link)));
}

async function inStaticDirs(dirs: readonly string[], relative: string): Promise<boolean> {
  for (const dir of dirs) {
    const info = await stat(path.join(dir, ...relative.split("/"))).catch(() => null);
    if (info?.isFile()) {
      return true;
    }
  }
  return false;
}

/**
 * P-5 第 3、4 条：
 * - 逐篇私有文章找它现在地址的页面文件；
 * - 搜索数据里找它的地址；
 * - 这次构建没有重新生成的旧页面、旧 RSS、旧搜索数据（Hugo 构建时不删旧文件）里，找它的地址和标题：
 *   文章移动、改名以后再设私有，旧地址的页面还留着，只认现在的地址就找不到。
 * 找到的按修改时间分成「这次构建生成的」和「以前留下的」。
 */
export async function checkPrivate(input: PrivateCheckInput): Promise<PrivateCheckResult> {
  const root = path.resolve(input.deployRoot);
  const findings = new Map<string, PrivateFinding>();
  const add = (page: PrivatePage, file: PrivateFindingFile) => {
    const key = page.path || page.permalink;
    const finding = findings.get(key) ?? { title: page.title, source: page.path, reason: page.reason, files: [] };
    if (!finding.files.some((item) => item.file === file.file)) {
      finding.files.push(file);
    }
    findings.set(key, finding);
  };

  for (const page of input.pages) {
    input.checkCancelled?.();
    for (const basePath of input.basePaths ?? ["/"]) {
      const relative = pageFileFor(page.permalink, basePath);
      if (!relative) {
        continue;
      }
      const file = path.resolve(root, ...relative.split("/"));
      if (!isInsideRoot(root, file)) {
        continue;
      }
      const info = await stat(file).catch(() => null);
      if (info?.isFile()) {
        add(page, { file: relative, type: "page", fresh: info.mtimeMs >= input.builtAfter });
      }
    }
  }

  const withUrl = input.pages.map((page) => ({ page, urls: urlMarkersOf(page), title: titlePatternOf(page) }));
  // 按标题找到的旧页面（文章移动、改名以后再设私有，旧地址的页面）：它原来的地址，第二遍拿去查别的旧文件
  const oldUrls = new Map<PrivatePage, Set<string>>();
  const scanned: Array<{ relative: string; search: boolean; fresh: boolean }> = [];
  for (const { relative, search } of await outputFiles(root)) {
    input.checkCancelled?.();
    const file = path.resolve(root, ...relative.split("/"));
    const info = await stat(file).catch(() => null);
    if (!info) {
      continue;
    }
    const fresh = info.mtimeMs >= input.builtAfter;
    // 这次构建生成的页面只认它对应的地址（上面已经查过），不读内容；搜索数据、旧文件读内容找痕迹。
    // 静态文件目录里来的不算旧文件（它们的修改时间是原文件的）
    if ((fresh && !search) || (!fresh && (await inStaticDirs(input.staticDirs ?? [], relative)))) {
      continue;
    }
    scanned.push({ relative, search, fresh });
    const text = await readFile(file, "utf8").catch(() => "");
    for (const { page, urls, title } of withUrl) {
      const byUrl = urls.some((marker) => text.includes(marker));
      const byTitle = !fresh && (title?.test(text) ?? false);
      if (byTitle && title) {
        const markers = oldUrls.get(page) ?? new Set<string>();
        oldUrlMarkers(relative, text, title, input.basePaths ?? ["/"]).forEach((marker) => markers.add(marker));
        oldUrls.set(page, markers);
      }
      if (byUrl || byTitle) {
        add(page, { file: relative, type: search ? "search" : "page", fresh });
      }
    }
  }

  // 第二遍：只有它用过的标签页、旧的搜索数据列着它原来的地址（标签页里的标题不在 <title> 里，第一遍认不出）
  const pending = [...oldUrls].filter(([, markers]) => markers.size > 0);
  if (pending.length > 0) {
    for (const { relative, search, fresh } of scanned) {
      input.checkCancelled?.();
      if (fresh && !search) {
        continue;
      }
      const text = await readFile(path.resolve(root, ...relative.split("/")), "utf8").catch(() => "");
      for (const [page, markers] of pending) {
        if ([...markers].some((marker) => text.includes(marker))) {
          add(page, { file: relative, type: search ? "search" : "page", fresh });
        }
      }
    }
  }

  return { total: input.pages.length, findings: [...findings.values()], deployRoot: root };
}

/** 私有检查找到的「以前留下的」文件 */
export function staleFiles(check: PrivateCheckResult): string[] {
  return [...new Set(check.findings.flatMap((finding) => finding.files.filter((file) => !file.fresh).map((file) => file.file)))];
}

/**
 * P-5「删除这些旧文件后重新发布」：只删私有检查列出的、以前留下的文件。
 * 有这次构建生成的就不删（那是 Hugo 配置或私有目录的问题，删了下次还会生成）；每个文件的真实位置必须在部署仓库里。
 */
export async function deleteStaleFiles(check: PrivateCheckResult, files: readonly string[]): Promise<string[]> {
  if (check.findings.some((finding) => finding.files.some((file) => file.fresh))) {
    throw new AppError("bad_request", "这次构建生成了私有文章的页面，删旧文件解决不了：请先按提示把文章设为私有，或检查 Hugo 配置里的 buildDrafts");
  }
  const allowed = new Set(staleFiles(check));
  const outside = files.find((file) => !allowed.has(file));
  if (outside !== undefined) {
    throw new AppError("bad_request", `不是私有检查找到的旧文件：${outside}`);
  }
  const root = await realpath(check.deployRoot);
  const deleted: string[] = [];
  for (const relative of new Set(files)) {
    const file = path.resolve(root, ...relative.split("/"));
    const real = await realpath(file).catch(() => null);
    if (real === null) {
      continue;
    }
    if (!isInsideRoot(root, real)) {
      throw new AppError("bad_request", `文件不在部署仓库里：${relative}`);
    }
    await rm(file, { force: true });
    deleted.push(relative);
  }
  return deleted;
}
