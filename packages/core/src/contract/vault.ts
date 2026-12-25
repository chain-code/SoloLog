import { z } from "zod";

/** 接口里的文章路径：相对内容仓库的 docs/，用 / 分隔；首页是空串（docs/architecture.md 3.1 节）。 */
export const docPathSchema = z.string().max(2048);

/** 内容仓库能不能用（K-1）。problems 是给人看的原因。 */
export interface VaultStatus {
  ok: boolean;
  path: string;
  problems: string[];
}

/** 目录树的节点（L-1～L-6、L-13）。 */
export interface TreeNode {
  key: string;
  type: "section" | "article";
  title: string;
  /** 目录：目录的路径；文章：文件的路径。都相对 docs/。根目录没有 */
  path?: string;
  /** 目录有目录页时，目录页的路径 */
  indexPath?: string;
  /** 特殊目录（目录页里 special: true，L-5） */
  special?: boolean;
  weight?: number;
  /** 目录页里 bookFlatSection: true，默认展开（L-3） */
  flat?: boolean;
  /** 目录页里 bookCollapseSection: true，默认收起，写了 flat 也收起（L-3） */
  collapse?: boolean;
  /** 私有（draft: true，L-13） */
  private?: boolean;
  children?: TreeNode[];
}

export type DocKind = "home" | "article" | "section";

/** 文章属性：从 front matter 读出来的字段（docs/architecture.md 2.2 节）。 */
export interface DocProps {
  title?: string;
  weight?: number;
  private: boolean;
  /** 目录页的 bookFlatSection（默认展开，L-12） */
  flat: boolean;
  /** 目录页的 bookCollapseSection（默认折叠，L-12） */
  collapse: boolean;
}

/**
 * 改属性（E-7、E-8、L-12）：只给要改的项；null、空串表示删掉这个字段。
 * flat、collapse 只用于目录页（bookFlatSection、bookCollapseSection）。
 */
export interface DocPropsPatch {
  title?: string | null;
  weight?: number | null;
  private?: boolean;
  flat?: boolean;
  collapse?: boolean;
}

/** 目录里有多少东西（L-11 删除前的确认） */
export interface SectionStats {
  articles: number;
  sections: number;
}

export interface Doc {
  /** 相对 docs/ 的路径；首页是空串 */
  path: string;
  kind: DocKind;
  /** 特殊目录的目录页（R-7） */
  special: boolean;
  title: string;
  props: DocProps;
  /** 正文（不含 front matter） */
  body: string;
  /** 文件全部字节的 sha256 前 16 位（docs/architecture.md 3.3 节） */
  version: string;
  /** front matter 解析失败时的原因 */
  frontMatterError?: string;
}

/** 每个仓库各自的状态：上次打开（R-9）。 */
export interface VaultState {
  lastOpened: string | null;
}

export interface SaveReceipt {
  binding: string;
  type: "draft" | "bookmark" | "tool";
  id: string;
  version: string;
}
export interface ManagedChange {
  workspace?: boolean;
  scope?: "inbox" | "catalog" | "both";
  receipts?: SaveReceipt[];
}

/** 内容仓库在外面被改了（K-3）：新的目录树，和变了、删了的文件（相对 docs/，首页是 ""）；bulk 表示整体变了 */
export interface VaultChangedEvent extends ManagedChange {
  tree: TreeNode[];
  changed: string[];
  removed: string[];
  bulk: boolean;
}
