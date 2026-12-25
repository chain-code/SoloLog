import { renderMermaidSVG } from "beautiful-mermaid";
import { expect, it, vi } from "vitest";
import { diagramsFor } from "../../src/site/diagrams.ts";
import { sha256Hex } from "../../src/util/hash.ts";
vi.mock("beautiful-mermaid", { spy: true });

const path = "docs/流程";
const graph = "graph TD\n  A[开始] --> B[结束]";

it("RES-06 WEB-01 只将 Mermaid 围栏转成可离线阅读的静态图", () => {
  const markdown = "图例\n\n~~~mermaid\n" + graph + "\n~~~\n\n~~~go\nhello\n~~~";
  const result = diagramsFor(path, markdown.replaceAll("\n", "\r\n"))!;
  expect(Object.keys(result)).toEqual([sha256Hex(graph)]);
  const svg = result[sha256Hex(graph)];
  expect(svg).toMatch(/^<svg[\s\S]*开始[\s\S]*结束[\s\S]*<\/svg>$/);
  expect(svg).not.toMatch(/@import|googleapis|<script|<foreignObject/);
  expect(diagramsFor(path, "代码\n\n```js\nmermaid\n```")).toBeUndefined();
  expect(diagramsFor(path, "无图")).toBeUndefined();
  expect(diagramsFor(path, "正文 mermaid\n\n~~~mermaid\n" + graph + "\n~~~")).toEqual(result);
});

it("RES-06 图表标签作为文本，出现未知图型报告所在文档与原始行", () => {
  const label = "flowchart LR\nA[<script>alert</script>] --> B";
  const svg = diagramsFor(path, "```mermaid\n" + label + "\n```")![sha256Hex(label)];
  expect(svg).toContain("&lt;script&gt;");
  expect(svg).not.toContain("<script>");
  const invalid = () => diagramsFor(path, "报告\n\n```mermaid\nunknown\n```");
  expect(invalid).toThrow(/docs\/流程.*第 3 行/);
});

it("WEB-01 渲染器返回带外部资源的图片时拒绝交付", () => {
  vi.mocked(renderMermaidSVG).mockReturnValueOnce('<svg><image href="https://example.invalid/p"/></svg>');
  expect(() => diagramsFor(path, "~~~mermaid\n" + graph + "\n~~~")).toThrow(/无法离线显示/);
});
