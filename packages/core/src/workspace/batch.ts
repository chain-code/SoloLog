import type { CommandArgs } from "../contract/commands.ts";

import type { TreeNode } from "../contract/vault.ts";

function documents(tree:TreeNode[]):string[] {
  return tree.flatMap(node => node.type==="article" ? node.path ?? [] : [node.indexPath ?? "",...documents(node.children ?? [])]);
}

export function documentBatch(before:TreeNode[],after:TreeNode[],scope:CommandArgs<"vault.reread">) {
  const changed = scope ? [...new Set(documents(before).concat(documents(after)))].filter(path =>
    "folder" in scope ? path.startsWith(scope.folder+"/") : path===scope.path) : [];
  return {bulk:!scope,reread:true,changed,removed:[]};
}
