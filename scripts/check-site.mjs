// 10 双端同步表。交付阶段从 07 读取，功能的主责、用例只在文档登记。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SKILL_FIELDS, SKILL_TABS } from "../packages/core/src/contract/skillFields.ts";
import { skillSchema } from "../packages/core/src/contract/workspace.ts";
import { BOOKMARK_SORT, TOOL_SORT, RESOURCE_READING_FIELDS, RESOURCE_TABS } from "../packages/core/src/contract/resourceFields.ts";
import { agentSchema, bookmarkSchema, toolSchema, workflowSchema } from "../packages/core/src/contract/resources.ts";
import { PUBLIC_FIELDS } from "../packages/core/src/site/resources.ts";
import { verifyTheme } from "../packages/core/src/site/bundle.ts";
import { buildSite } from "./build-site.mjs";

const root = path.resolve(import.meta.dirname, "..");
const read = file => readFileSync(path.join(root, file), "utf8");
const doc = name => read("docs/proposals/workspace/" + name + ".md");
export function documents() {
  return {
    product: doc("01-product"), architecture: doc("02-architecture"),
    legacy: doc("05-legacy"), engineering: doc("08-engineering"), rollout: doc("07-rollout"), matrix: doc("10-theme-sync"),
  };
}

function numbers(text) {
  return Array.from(text.matchAll(/([A-Z]+)-(\d\d)(?:～(\d\d))?/g)).flatMap(([, prefix, first, last]) =>
    Array.from({ length: Number(last ?? first) - Number(first) + 1 }, (_, i) =>
      prefix + "-" + String(Number(first) + i).padStart(2, "0")));
}

function unique(values, owner) {
  const found = new Set();
  for (const key of values) {
    assert(!found.has(key), `${owner} 重复登记 ${key}`);
    found.add(key);
  }
  return found;
}

function firstColumn(doc) {
  return Array.from(doc.matchAll(/^\| ([A-Z]+-\d\d[^|]*)\|/gm)).flatMap(row => numbers(row[1]));
}

function legacyBaseline(legacy) {
  const rows = [...legacy.matchAll(/^\| ([A-Z]+-\d+) [^|]*\| (保留|调整|移位|替代)/gm)];
  const active = unique(rows.map(row => row[1]), "05 在用");
  assert.equal(active.size, 93, "05 缺少原功能");
  const retired = [...legacy.matchAll(/^\| ([A-Z]+-\d+) \| (?!保留|调整|移位|替代)/gm)].map(row => row[1]);
  assert.deepEqual(new Set(retired), new Set(["S-4", "A-9", "J-6", "P-6"]));
  assert(!retired.some(id => active.has(id)));
  const rules = [...legacy.matchAll(/^\| (\d+)\u3000/gm)].map(row => Number(row[1]));
  assert.deepEqual(rules, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "05 通用规则不完整");
}

export function review({ product, architecture, rollout, matrix, legacy, engineering }) {
  legacyBaseline(legacy);
  const ids = unique(firstColumn(product), "01");
  assert(ids.size >= 44, "01 首批目标缺失");
  assert.deepEqual(unique(firstColumn(architecture), "02"), ids, "02 主责与 01 不符");
  const decisions=engineering.split("## MCP 接入评估表")[1]??"";
  const assigned=Array.from(decisions.matchAll(/^\| ([A-Z]+-\d\d[^|]*)\| (复用|新增受控工具|仅桌面) \| ([^|\n]+) \|$/gm));
  assert(assigned.every(row=>row[3].trim()),"MCP 接入决定缺少理由");
  assert.deepEqual(unique(assigned.flatMap(row=>numbers(row[1])), "08 MCP"),ids,"08 MCP 接入决定和理由必须覆盖 01");
  const steps = Array.from(rollout.matchAll(/^\| (\d)\u3000[^|]+\| ([^|]+)\|/gm));
  assert.deepEqual(steps.map(step => step[1]), [..."0123456"], "07 缺少交付阶段");
  const planned = steps.slice(1).map(step => numbers(step[2].split("。")[0]));
  assert.deepEqual(unique(planned.flat(), "07"), ids, "07 阶段与 01 不符");
  assert(matrix.includes("| 用例键 | 编号 | 方式 | 桌面侧 | 站点侧及必须验证的差别 |"), "10 表头已变");
  const rows = [...matrix.matchAll(/^\| ([a-z]+) \| ([^|]+) \| (共用|对照|仅桌面|仅站点) \|/gm)];
  const keys = unique(rows.map(row => row[1]), "10");
  assert.deepEqual(unique(rows.flatMap(row => numbers(row[2])), "10"), ids, "10 用例与 01 不符");
  const delivered = new Set(planned.slice(0, 6).flat());
  const stage = new Set(rows.filter(row => numbers(row[2]).some(n => delivered.has(n))).map(row => row[1]));
  return { ids, keys, stage };
}

// 本阶段已交付的消费点，随新布局或交付阶段扩展。站点排除项由浏览测试核实。
const resourceView = "packages/app/src/renderer/features/resources/ResourceView.vue";
const resourceTest = "packages/app/e2e/resources.spec.ts";
const consumers = {
  abilities: ["packages/app/src/renderer/features/abilities/AbilitiesPage.vue", "packages/app/e2e/workspace.spec.ts"],
  memory: ["packages/core/src/memory/index.ts", "packages/app/src/renderer/features/memory/MemoryPage.vue",
    "packages/core/test/memory.test.ts", "packages/app/e2e/workspace.spec.ts"],
  delivery: ["packages/app/src/renderer/features/jobs/PublicationScope.vue", "packages/app/e2e/publication.spec.ts",
    "packages/core/src/publish/service.ts", "packages/core/src/site/output.ts", "packages/core/test/publish/service.test.ts"],
  shell: ["packages/app/src/renderer/shell/WorkspaceNav.vue", "packages/app/e2e/layout.spec.ts"],
  home: ["packages/app/src/renderer/features/home/HomePage.vue", "packages/core/test/site/libraries.test.ts"],
  article: ["packages/app/src/renderer/features/reader/ReaderView.vue", "packages/app/e2e/reading.spec.ts"],
  bookmarks: ["packages/app/src/renderer/features/resources/BookmarkCards.vue", resourceTest],
  tool: [resourceView, resourceTest, "packages/app/e2e/resourceSample.ts"],
  agent: [resourceView, resourceTest, "packages/core/test/site/resources.test.ts"],
  workflow: [resourceView, resourceTest, "packages/core/test/site/collection.test.ts"],
  search: ["packages/core/src/contract/resources.ts", resourceTest, "themes/solobase/site.js"],
  relations: ["packages/core/src/library/relations/service.ts", "packages/core/test/library/resources.test.ts"],
  lifecycle: ["packages/core/src/library/application/maintenance.ts", "packages/core/src/library/history/service.ts",
    "packages/core/test/library/resources.test.ts"],
  skill: ["packages/app/src/renderer/features/skills/SkillView.vue", "packages/app/e2e/skillSample.ts",
    "packages/core/test/skills/definition.test.ts"],
  inbox: ["packages/core/src/contract/workspace.ts", "packages/app/e2e/workspace.spec.ts",
    "packages/core/src/library/intake/capture.ts", "packages/core/src/library/intake/receipts.ts", "packages/core/test/inbox/capture.test.ts"],
  visibility: ["packages/core/src/contract/visibility.ts", "packages/core/test/site/skills.test.ts"],
  projects: ["packages/app/src/renderer/features/projects/ProjectPage.vue", "packages/app/e2e/projects.spec.ts",
    "packages/core/src/ai/project.ts", "packages/core/test/projects/service.test.ts",
    "packages/core/src/projects/inventory.ts", "packages/core/src/library/application/originals.ts", "packages/core/test/projects/inventory.test.ts",
    "packages/app/src/renderer/features/projects/InstallDialog.vue", "packages/app/e2e/install.spec.ts",
    "packages/core/src/install/service.ts"],
  execution: ["packages/app/src/renderer/components/runs/RunAction.vue", "packages/app/e2e/runs.spec.ts",
    "packages/core/src/runs/service.ts", "packages/core/test/runs/resources.test.ts"],
  clients: ["packages/app/src/renderer/features/settings/AiPane.vue", "packages/app/e2e/ai.spec.ts",
    "packages/core/src/ai/materials.ts", "packages/core/src/ai/editing.ts", "packages/mcp/src/tools.ts",
    "packages/app/src/renderer/features/assistant/MaterialPicker.vue", "packages/app/src/renderer/features/settings/McpClients.vue",
    "packages/core/src/library/authorized.ts", "packages/core/src/workspace/access.ts", "packages/app/e2e/mcp.spec.ts"],
  local: ["packages/app/src/renderer/features/settings/SettingsDialog.vue", "packages/core/test/contextSearch.test.ts",
    "packages/core/src/upload/managed.ts", "packages/core/test/git/managed.test.ts"],
  web: ["scripts/test-site.mjs", "packages/core/test/site/bundle.test.ts"],
};
const templates = {
  shell: ["_partials/navbar", "_partials/solobase/tree", "_partials/solobase/pages", "_partials/solobase/icon"],
  home: ["home", "_partials/solobase/articles"],
  bookmarks: ["bookmarks/list", "bookmarks/single", "_partials/solobase/bookmark", "_partials/solobase/cards"],
  lifecycle: ["alias"],
  skill: ["_partials/solobase/list", "_partials/solobase/resource"],
  relations: ["_partials/solobase/relations"],
  search: ["_partials/solobase/search"],
  article: ["docs/list", "docs/single", "_partials/solobase/article", "_partials/solobase/headings", "_shortcodes/columns",
    "_markup/render-codeblock", "_markup/render-heading", "_markup/render-link", "_markup/render-image",
    "_markup/render-passthrough"],
  web: ["404", "list", "single", "_partials/head", "_partials/scripts",
    "_partials/footer", "_partials/banner"],
};

export function checkDesktopExclusions(sample) {
  for (const marker of ["PRIVATE_PROJECT_NAME", "PRIVATE_EVIDENCE", "PRIVATE_DIALOG", "PRIVATE_RECEIPT", "PRIVATE_MCP_KEY", "PRIVATE_CAPTURE",
    "PRIVATE_INSTALLATION", "PRIVATE_RUN_ARGS", "PRIVATE_RUN_LOG", "PRIVATE_RUN_OUTPUT", "PRIVATE_SCRIPT_BYTES",
    "PRIVATE_PROJECT_ASSET", "PRIVATE_PROJECT_ENTRY", "PRIVATE_MEMORY_TEXT", "PRIVATE_MEMORY_REVIEW", "PRIVATE_MEMORY_USE"]) {
    assert(sample.includes(marker), `站点排除验证缺少 ${marker}`);
  }
}

function checkConsumers(stage) {
  checkDesktopExclusions(read("scripts/test-site.mjs"));
  assert.deepEqual(new Set(Object.keys(consumers)), stage, "已交付用例与阶段 1～6 不符");
  for (const [key, files] of Object.entries(consumers)) {
    for (const file of files) assert(read(file).length, `${key} 缺少 ${file}`);
  }
  for (const key of ["home", "shell"]) assert(read(consumers[key][0]).includes("LIBRARIES"));
  assert.deepEqual(unique(SKILL_FIELDS.map(item => item.key), "RES-08"), new Set(Object.keys(skillSchema.shape)),
    "RES-08 请核对 Skill 新字段的阅读次序和公开规则");
  for (const name of ["SKILL_FIELDS", "SKILL_TABS"]) assert(read(consumers.skill[0]).includes(name));
  for (const file of ["packages/app/e2e/workspace.spec.ts", "scripts/test-site.mjs"]) assert(read(file).includes("SKILL_SAMPLE"));
  for (const file of [resourceTest, "scripts/test-site.mjs"]) assert(read(file).includes("RESOURCE_SAMPLE"));
  for (const name of ["RESOURCE_READING_FIELDS", "RESOURCE_TABS"]) assert(read(resourceView).includes(name));
  for (const file of [consumers.bookmarks[0], "themes/solobase/site.js"]) assert(read(file).includes("bookmarkOrder"));
  assert.match(read("packages/app/electron-builder.yml"), /from: dist\/site\s+to: site/);
  assert.match(read("packages/app/scripts/pack.mjs"), /run\("npm run build"\)/);
  assert.match(read("packages/app/package.json"), /scripts\/build-site\.mjs/);
}

function checkReading(directory, prefix) {
  const data = JSON.parse(readFileSync(path.join(directory, "themes/solobase/data/reading.json"), "utf8"));
  assert.deepEqual(data.sort, {bookmarks:BOOKMARK_SORT,tools:TOOL_SORT});
  assert.deepEqual(data.tabs, RESOURCE_TABS);
  assert.deepEqual(data.tabs.skills, SKILL_TABS);
  assert.deepEqual(data.fields.skills, SKILL_FIELDS);
  const descriptions = {
    tools: [toolSchema, ["kind"], []],
    agents: [agentSchema, [], ["permissions", "instructions"]],
    workflows: [workflowSchema, [], []],
    bookmarks: [bookmarkSchema, ["repoId", "name", "kind", "title"], ["note"]],
  };
  for (const [key, [schema, metadata, local]] of Object.entries(descriptions)) {
    const list = RESOURCE_READING_FIELDS[key];
    const keys = list.map(item => item.key);
    assert.deepEqual(unique([...metadata, ...keys], key), new Set(Object.keys(schema.shape)), `${key} 请核对新增字段`);
    assert.deepEqual(unique([...local, ...PUBLIC_FIELDS[key]], key), new Set(keys), `${key} 缺少公开判断`);
    assert.deepEqual(data.fields[key], list.filter(item => !local.includes(item.key)), `${key} 未按授权顺序打包`);
  }
  const view = read(prefix + "_partials/solobase/resource.html");
  for (const key of ["fields", "tabs"]) assert(view.includes("hugo.Data.reading." + key));
}

function checkTemplates(directory) {
  const { files } = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
  const prefix = "themes/solobase/layouts/";
  const actual = Object.keys(files).filter(name => name.startsWith(prefix));
  const expected = Object.values(templates).flat().map(name => prefix + name + ".html");
  assert.deepEqual(new Set(actual), unique(expected, "主题"), "新增或缺少布局，请对照 10 登记用例");
  for (const name of ["reading.css", "reading-tokens.css"]) {
    assert(read("packages/app/src/renderer/styles/tokens.css").includes(`@import "./${name}"`));
    assert(read("themes/solobase/layouts/_partials/head.html").includes('"' + name.slice(0, -4) + '"'));
    assert.equal(readFileSync(path.join(directory, "themes/solobase/assets/css", name), "utf8"),
      read("packages/app/src/renderer/styles/" + name));
  }
  for (const name of ["home", "_partials/navbar"]) {
    assert(read("themes/solobase/layouts/" + name + ".html").includes("hugo.Data.libraries"));
  }
  checkReading(directory, prefix);
}

/** 打包后按 Electron 实际的 resources 目录验收，避免回退到开发态路径。 */
export async function verifyResources(resources) {
  const site = path.join(resources, "site");
  await verifyTheme(site);
  assert.equal(readFileSync(path.join(site, "manifest.json"), "utf8"), read("packages/app/dist/site/manifest.json"));
  assert(readFileSync(path.join(resources, "mcp/sololog-mcp.mjs")).length > 0, "缺少 MCP 服务");
}

if (import.meta.main) {
  const { ids, keys, stage } = review(documents());
  checkConsumers(stage);
  const directory = await mkdtemp(path.join(os.tmpdir(), "solobase-check-"));
  try {
    await buildSite(directory);
    checkTemplates(directory);
    const built = "packages/app/dist/site";
    if (existsSync(path.join(root, built))) {
      await verifyTheme(path.join(root, built));
      assert(read(built + "/manifest.json") === readFileSync(path.join(directory, "manifest.json"), "utf8"),
        "应用内主题过期，请运行 node scripts/build-site.mjs 重新组装");
    }
    if (process.argv[2]) await verifyResources(path.resolve(process.argv[2]));
    console.log(`${ids.size} 项功能、${keys.size} 个双端用例，已接入 ${[...stage].join("、")}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
