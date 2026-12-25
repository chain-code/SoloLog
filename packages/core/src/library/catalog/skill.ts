import MarkdownIt, { type Env, type Token } from "markdown-it";
import { stringify } from "yaml";
import { AppError } from "../../contract/errors.ts";
import { SKILL_FIELDS } from "../../contract/skillFields.ts";
import type { SkillFields } from "../../contract/workspace.ts";
import { parseFrontMatterInner } from "../../vault/frontMatter.ts";
import { splitFile } from "../../vault/frontMatterEdit.ts";
import { normalizeRelPath } from "../../vault/paths.ts";

// 只分析标记，不生成 HTML。默认被 markdown-it 忽略的 file: 等地址也要纳入检查。
const markdown = new MarkdownIt();
markdown.validateLink = () => true;

function invalid(field: string, message: string): never {
  throw new AppError("bad_request", message, { field });
}

function packagePaths(paths: string[]): Set<string> {
  const all = ["SKILL.md", ...paths];
  const seen = new Set<string>();
  for (const name of all) {
    if (normalizeRelPath(name) !== name) invalid("files", `无效的包内路径：${name}`);
    const key = name.normalize("NFC").toLowerCase();
    if (seen.has(key)) invalid("files", `包内路径重复：${name}`);
    seen.add(key);
  }
  for (const key of seen) {
    for (const { index } of key.matchAll(/\//g)) {
      const folder = key.slice(0, index);
      if (seen.has(folder)) invalid("files", `文件与目录同名：${folder}`);
    }
  }
  return new Set(all);
}

function checkReference(url: string, paths: Set<string>): void {
  if (url.startsWith("#")) return;
  if (/^https?:\/\//i.test(url)) {
    const parsed = URL.parse(url);
    if (parsed && !parsed.username && !parsed.password) return;
    invalid("files", "请检查外部链接，不能包含凭据");
  }
  let file;
  try {
    file = decodeURIComponent(url.split(/[?#]/)[0]).replace(/^\.\//, "");
  } catch {
    invalid("files", "包内引用的编码无效");
  }
  if (!paths.has(file)) invalid("files", `缺少包内文件或引用越界：${file}`);
}

function checkLinks(text: string, paths: Set<string>): void {
  for (const token of markdown.parse(text, {})) {
    if (!token.children) continue;
    for (const child of token.children) {
      const url = child.attrGet("href") ?? child.attrGet("src");
      if (url !== null) checkReference(String(url), paths);
    }
  }
}

function validate(title: string, skill: SkillFields, files: string[]): void {
  if (!title.trim()) invalid("title", "请填写 Skill 名称");
  if (!skill.scenario.trim()) invalid("scenario", "请填写适用场景");
  if (!skill.steps.length || skill.steps.some(step => !step.trim())) invalid("steps", "请至少填写一步，步骤不能留空");
  const paths = packagePaths(files);
  for (const text of SKILL_FIELDS.flatMap(field => skill[field.key])) checkLinks(text, paths);
}

function numberedSteps(steps: string[]): string {
  return steps.map((step, index) => {
    const prefix = `${index + 1}. `;
    return prefix + step.trim().replace(/\r?\n/g, "\n" + " ".repeat(prefix.length));
  }).join("\n");
}

/** RES-08 适用场景是原生 description；其余四节为普通 Markdown。 */
export function skillEntry(title: string, skill: SkillFields, paths: string[]): string {
  validate(title, skill, paths);
  const header = stringify({ name: title.trim(), description: skill.scenario.trim() }, { lineWidth: 0, defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN" });
  const sections = SKILL_FIELDS.slice(1).map(({ key, title }) => {
    const value = skill[key];
    const text = Array.isArray(value) ? numberedSteps(value) : value.trim();
    return { key, title, text: text.replace(/\r\n/g, "\n") };
  });
  const body = sections.map(({ title, text }) => `## ${title}\n\n${text}`).join("\n\n");
  // 归档前回读，避免正文中的同名标题或未闭合代码块吞掉后续区块。
  const parsed = sectionsOf(body).sections;
  for (const { key, title, text } of sections) {
    if (parsed[key] !== text) invalid(key, `请检查“${title}”区块的标题或代码围栏`);
  }
  return `---\n${header}---\n\n${body}\n`;
}

type Sections = Partial<Record<keyof SkillFields, string>>;

function sectionsOf(body: string) {
  const env: Env = {};
  const blocks = markdown.parse(body, env);
  const lines = body.split(/\r?\n/);
  const sections: Sections = {};
  const headings: string[] = [];
  let current: { key: keyof SkillFields; start: number } | undefined;
  for (const [index, block] of blocks.entries()) {
    if (block.type !== "heading_open" || block.level !== 0 || !block.map) continue;
    const title = blocks[index + 1].content;
    const field = SKILL_FIELDS.find(candidate => candidate.title === title);
    if (!field) {
      if (block.tag !== "h1") headings.push(title);
      continue;
    }
    if (current) sections[current.key] = lines.slice(current.start, block.map[0]).join("\n").trim();
    current = { key: field.key, start: block.map[1] };
  }
  if (current) sections[current.key] = lines.slice(current.start).join("\n").trim();
  return { sections, headings, blocks, env };
}

function stepsOf(text = ""): string[] {
  const lines = text.split(/\r?\n/);
  const steps: string[] = [];
  for (const block of markdown.parse(text, {})) {
    if (block.type !== "list_item_open" || block.level !== 1 || !block.map) continue;
    const item = lines.slice(...block.map);
    const first = item[0].replace(/^\s*(?:[-+*]|\d+[.)])\s*/, "");
    const continuation = new RegExp(`^ {0,${item[0].length - first.length}}`);
    steps.push([first, ...item.slice(1).map(line => line.replace(continuation, ""))].join("\n").trim());
  }
  return steps;
}

function values({ inputs = "", result = "", example = "" }: Sections, scenario: string, steps: string[]): SkillFields {
  return { scenario, inputs, result, steps, example };
}

export function parseSkill(entry: string, paths: string[]): { title: string; skill: SkillFields } {
  const { inner, body } = splitFile(entry);
  if (!inner) invalid("files", "缺少 SKILL.md 或入口缺少文件头");
  const { fields, error } = parseFrontMatterInner(inner);
  if (error || typeof fields.name !== "string" || typeof fields.description !== "string") {
    invalid("files", "缺少 SKILL.md 或入口的 name、description 无效");
  }
  const { sections } = sectionsOf(body);
  const skill = values(sections, fields.description, stepsOf(sections.steps));
  validate(fields.name, skill, paths);
  return { title: fields.name, skill };
}

function label(field:unknown,fallback:string) {
  return typeof field==="string" && field.trim() || fallback;
}

/** PROJ-08 只有可无损往返的标准入口才按五段展示，其他客户端的章节和文件头原样保留。 */
export function projectSkill(entry:string, paths:string[], fallback:string) {
  try {
    const {title,skill} = parseSkill(entry,paths);
    if (skillEntry(title,skill,paths) === entry) return {title,skill,body:""};
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
  }
  if (!entry.trim()) invalid("body","SKILL.md 不能为空");
  const {inner} = splitFile(entry);
  const {fields,error} = parseFrontMatterInner(inner ?? "");
  if (error) invalid("body","请检查 SKILL.md 文件头");
  const title = label(fields.name,fallback);
  const scenario = label(fields.description,title);
  return {title,skill:values({},scenario,[]),body:entry};
}

// 文章附件仍属于原文。沿用同一份链接定义，只留可见文字，保留多行步骤的缩进。
function articleText(text: string, env: Env): string {
  return text.split(/\r?\n/).map(line => {
    if (/^ {0,3}\[[^\]]+\]:/.test(line)) return "";
    const tokens: Token[] = [];
    markdown.inline.parse(line, markdown, env, tokens);
    const words = tokens.filter(token => token.type !== "image");
    return markdown.renderer.renderInlineAsText(words, markdown.options, env);
  }).join("\n").trim();
}

function introduction(blocks: Token[], title: string, plain: (value: string) => string) {
  for (const [index, block] of blocks.entries()) {
    if (block.type !== "paragraph_open" || block.level !== 0) continue;
    const text = plain(blocks[index + 1].content);
    if (text) return text;
  }
  return title;
}

/** 本地预览只摘取文章已有段落和步骤，不推断缺失字段。 */
export function extractSkill(title: string, body: string): SkillFields {
  const { sections, headings, blocks, env } = sectionsOf(body);
  const plain = (text = "") => articleText(text, env);
  const list = stepsOf(sections.steps ?? body);
  return {
    scenario: sections.scenario === undefined ? introduction(blocks, title, plain) : plain(sections.scenario),
    inputs: plain(sections.inputs),
    result: plain(sections.result),
    steps: (list.length ? list : headings).map(plain).filter(Boolean),
    example: plain(sections.example),
  };
}
