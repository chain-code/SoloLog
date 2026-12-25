import type { ManagedChange, SaveReceipt } from "../contract/vault.ts";
import { WorkspaceFiles } from "./workspace.ts";

export function managedScope(key: string) {
  const [root,area] = key.split("/");
  if (root === "inbox") return "inbox";
  if (root !== ".solobase") return "catalog";
  if (["tools","locations","categories","links","skills","agents","workflows","articles"].includes(area)) return "catalog";
  return "both";
}

function metadata(key:string) {
  if (key.startsWith("tools/")) return key.endsWith("/tool.yaml");
  return key.endsWith(".json");
}

type Expected = { receipt: SaveReceipt; digest: string };

/** 回执只对已核对的元数据有效。其他来源、外删、混合修改和附件都按外改处理。 */
export class ManagedChanges {
  private readonly expected = new Map<string,Expected>();
  private readonly pending = new Set<string>();

  add(key: string) {
    this.pending.add(key);
  }

  note(receipt: SaveReceipt, edits: {key:string; after:string|null}[]) {
    for (const {key,after} of edits) {
      if (!after || !metadata(key)) continue;
      this.expected.set(key,{ receipt,digest:after });
    }
  }

  async take(root: string): Promise<ManagedChange> {
    if (!this.pending.size) return {};
    const keys = new Set(this.pending);
    this.pending.clear();
    const scopes = new Set([...keys].map(managedScope));
    const scope = scopes.size === 1 ? [...scopes][0] : "both";
    const receipts = await this.verify(root,keys);
    return { workspace:true, scope, ...(receipts && {receipts}) };
  }

  private async verify(root: string, keys: Set<string>) {
    const files = new WorkspaceFiles(root, () => {});
    const receipts = new Set<SaveReceipt>();
    for (const key of keys) {
      const match = this.expected.get(key);
      this.expected.delete(key);
      if (!match) continue;
      const info = await files.describe(key,key,"").catch(() => undefined);
      if (info?.digest !== match.digest) continue;
      receipts.add(match.receipt);
      keys.delete(key);
      if (match.receipt.type === "draft") {
        keys.delete("inbox/" + match.receipt.id);
        keys.delete("inbox");
      }
    }
    if (!keys.size) return [...receipts];
  }
}
