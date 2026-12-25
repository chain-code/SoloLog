import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// 按消费方登记公开入口。这里列出的只有跨模块协作，同一模块内部另做分层检查。
const consumers = {
  library: [],
  projects: ["library/project.ts","index/tokenize.ts"],
  install: ["library/installation.ts"],
  runs: [],
  ai: ["library/assistant.ts"],
  upload: [],
  publish: ["library/publication.ts","site/collection.ts","site/output.ts","site/bundle.ts",
    "site/articles.ts","site/resources.ts","site/routes.ts","site/example.ts","site/review.ts"],
  workspace: ["library/authorized.ts","publish/configuration.ts","ai/backend.ts","index/service.ts","index/tokenize.ts"],
  index: [],
  site: [],
  memory: [],
};
const hosts = new Set(["context.ts","composition","index.ts"]);
const support = new Set(["contract","logger.ts","model.ts","platform.ts","util","git","jobs","settings","vault","images"]);
const owner = file => file.split("/")[0];

function checkEntry([source,target]) {
  const from = owner(source);
  const to = owner(target);
  for (const name of [from,to]) {
    if (!(Object.hasOwn(consumers,name) || support.has(name) || hosts.has(name))) {
      throw new Error("未登记模块 " + name + "，请先核对职责及入口");
    }
  }
  if (target==="vault/backup.ts" && source!=="composition/delivery.ts") {
    throw new Error("越界引用 " + source + " → " + target);
  }
  if (from===to || hosts.has(from) || support.has(to) || consumers[from]?.includes(target)) return;
  throw new Error("越界引用 " + source + " → " + target);
}

function staticPaths(file, content) {
  const source = ts.createSourceFile(file,content,ts.ScriptTarget.Latest);
  function inspect(node) {
    if (ts.isCallExpression(node) && (node.expression.kind===ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text==="require"))) {
      const specifier = node.arguments[0];
      if (!specifier || !ts.isStringLiteralLike(specifier)) throw new Error(file+" 的模块路径必须是常量");
    }
    ts.forEachChild(node,inspect);
  }
  inspect(source);
}

export function importsOf(file, content) {
  staticPaths(file,content);
  return ts.preProcessFile(content, true, true).importedFiles
    .filter(({fileName}) => {
      if (fileName==="@sololog/core" || fileName.startsWith("@sololog/core/") ||
          path.win32.isAbsolute(fileName) || fileName.startsWith("file:")) {
        throw new Error(file+" 不能通过此模块路径回引核心 "+fileName);
      }
      return fileName.startsWith(".");
    })
    .map(({fileName}) => [file,path.posix.join(path.posix.dirname(file),fileName)]);
}

function assertAcyclic(edges) {
  const graph = new Map();
  for (const [source, target] of edges) {
    if (source === target) continue;
    if (!graph.has(source)) graph.set(source,new Set());
    graph.get(source).add(target);
  }
  const done = new Set();
  function visit(node, parents) {
    if (done.has(node)) return;
    if (parents.includes(node)) throw new Error("模块循环 " + [...parents,node].join(" → "));
    for (const next of graph.get(node) ?? []) visit(next,[...parents,node]);
    done.add(node);
  }
  for (const node of graph.keys()) visit(node,[]);
}

export function checkGraph(edges) {
  assertAcyclic(edges.map(pair => pair.map(owner)));
  for (const module of ["library","runs","projects","install","upload","publish","workspace","ai"]) {
    const internal = edges.filter(pair => pair.every(f => owner(f)===module));
    assertAcyclic(internal.map(pair => pair.map(f => f.split("/")[1])));
  }
  edges.forEach(checkEntry);
}

if (import.meta.main) {
  const root = "packages/core/src";
  const files = readdirSync(root,{ recursive:true }).filter(file=>file.endsWith(".ts"));
  const edges = files.flatMap(file=>importsOf(file.replaceAll("\\","/"),readFileSync(path.join(root,file),"utf8")));
  checkGraph(edges);
  console.log("模块依赖检查通过，共 " + files.length + " 个核心文件");
}
