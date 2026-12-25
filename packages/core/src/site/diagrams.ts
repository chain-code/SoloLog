import { renderMermaidSVG } from "beautiful-mermaid";
import MarkdownIt from "markdown-it";
import { sha256Hex } from "../util/hash.ts";

const markdown = new MarkdownIt();
const supported = /^(?:graph|flowchart|stateDiagram(?:-v2)?|sequenceDiagram|classDiagram|erDiagram|xychart(?:-beta)?)\b/i;
const externalOrActive = /@import|url\(\s*[^#]|\bhref\s*=|<(?:script|foreignObject|image)\b|\son\w+=/i;

// SVG 仅以 img 展示。移掉渲染器的在线字体，禁用外部引用与图中操作。
function diagram(source: string, route: string, line: number) {
  try {
    const syntax = source.replace(/^[ \t]*%%.*$/gm, "").trim();
    if (!supported.test(syntax)) throw new Error();
    const svg = renderMermaidSVG(syntax, { font: "system-ui" }).replace(/^\s*@import .+;$/gm, "");
    if (externalOrActive.test(svg)) throw new Error();
    return svg;
  } catch {
    throw new Error(`${route} 第 ${line} 行的 Mermaid 图表无法离线显示，请核对语法和图型`);
  }
}

/** WEB-01 只处理真实围栏，图表与 Hugo 代码块按去掉首尾空白的内容配对。 */
export function diagramsFor(route: string, body: string) {
  if (!/mermaid/i.test(body)) return;
  const diagrams: Record<string, string> = {};
  for (const block of markdown.parse(body, {})) {
    if (block.type !== "fence" || !/^mermaid\b/i.test(block.info.trim())) continue;
    const source = block.content.trim();
    diagrams[sha256Hex(source)] = diagram(source, route, block.map![0] + 1);
  }
  return Object.keys(diagrams).length ? diagrams : undefined;
}
