import type { FolderImpact } from "../../contract/library.ts";
import type { CommandArgs } from "../../contract/commands.ts";
import { AppError, isAppError } from "../../contract/errors.ts";
import type { Doc, DocPropsPatch, TreeNode, VaultStatus } from "../../contract/vault.ts";
import { History } from "../history/service.ts";
import { resolveVaultAsset, type VaultAsset } from "../../vault/assets.ts";
import {
  createDoc,
  moveDoc,
  type NewDocContent,
  readDoc,
  renameDoc,
  saveDoc,
  setDocProps,
  trashDoc,
  updateDoc,
  type VaultContext,
} from "../../vault/docs.ts";
import { readGuide } from "../../vault/guide.ts";
import {
  createSection,
  moveSection,
  renameSection,
  setSectionProps,
} from "../../vault/sections.ts";
import { removeSection, sectionImpact } from "../../vault/sectionRemoval.ts";
import { VaultSession } from "../../vault/session.ts";
import { type VaultChangeBatch } from "../../vault/watcher.ts";

export interface Articles {
  status(): Promise<VaultStatus>;
  /** 目录树常驻内存；refresh 为真时重新扫描（K-5） */
  tree(refresh?: boolean): Promise<TreeNode[]>;
  reread(scope?:CommandArgs<"vault.reread">): Promise<TreeNode[]>;
  readDoc(docPath: string): Promise<Doc>;
  /** 知识库约定的正文（K-6，MCP 的 read_guide）；没有时是 null */
  guide(): Promise<string | null>;
  resolveAsset(repoRelPath: string): Promise<VaultAsset>;
  saveDoc(docPath: string, body: string, version: string): Promise<{ version: string; recreated: boolean }>;
  setDocProps(docPath: string, patch: DocPropsPatch, version: string): Promise<{ version: string }>;
  createDoc(sectionPath: string, name: string): Promise<{ path: string; version: string }>;
  renameDoc(docPath: string, name: string): Promise<{ path: string }>;
  moveDoc(docPath: string, sectionPath: string): Promise<{ path: string }>;
  trashDoc(docPath: string): Promise<void>;
  createSection(parentPath: string, name: string): Promise<{ path: string }>;
  renameSection(sectionPath: string, name: string): Promise<{ path: string }>;
  moveSection(sectionPath: string, parentPath: string): Promise<{ path: string }>;
  sectionImpact(input: CommandArgs<"section.impact">): Promise<FolderImpact>;
  removeSection(input: CommandArgs<"section.remove">): Promise<{folder:string}>;
  setSectionProps(sectionPath: string, patch: DocPropsPatch, version?: string): Promise<{ version: string }>;
}

interface Host {
  session: VaultSession;
  context(): Promise<VaultContext>;
  invalidateArticles(): void;
  requireVault(): Promise<string>;
  onBatch(root:string,batch:VaultChangeBatch):Promise<void>;
  vaultStatus: Articles["status"];
  reread: Articles["reread"];
  cachedTree(refresh:boolean):Promise<{nodes:TreeNode[]}>;
}

function articleWriter({context, session, invalidateArticles}: Host, versions:History) {
  /**
   * 「读、核对版本号、写」这类改动（M-5）：拿着这个仓库的写锁做，另一个进程（应用和外部工具）同时改时排队，
   * 不会两边都以为成功、一边的改动悄悄丢掉。只读的统计不拿锁。
   */
  return async function withVaultWrite<T>(
    run: (vault: VaultContext) => Promise<T>, before?: string, next?: (result: T) => string | undefined,
  ): Promise<T> {
    const vault = await context();
    return session.write(vault.vaultRoot, async () => {
      const remember = before && !next ? await versions.beforeArticle(vault.vaultRoot,before) : undefined;
      const result = await run(vault);
      invalidateArticles();
      remember?.();
      if (before && next) versions.relocate(vault.vaultRoot,before,next(result));
      return result;
    }, before, next);
  };
}

interface ArticleAuthorization {
  ensure(root:string, key:string, directory:boolean):Promise<void>;
  verify():Promise<void>;
}

/** MCP-02 在同一仓锁内重验访问范围。创建冲突时先复核已有文章能否向客户端披露。 */
function authorizedWrites(write:ReturnType<typeof articleWriter>) {
  return {
    update(auth:ArticleAuthorization, key:string, change:Parameters<typeof updateDoc>[2], version:string) {
      return write(async vault => {
        await auth.ensure(vault.vaultRoot,key,false);
        return updateDoc({...vault,beforeWrite:auth.verify},key,change,version);
      },key);
    },
    create(auth:ArticleAuthorization, dir:string, title:string, input:NewDocContent) {
      return write(async vault => {
        await auth.ensure(vault.vaultRoot,dir,true);
        try {
          return await createDoc({...vault,beforeWrite:auth.verify},dir,title,{...input,private:input.private ?? true});
        } catch (error) {
          if (isAppError(error) && typeof error.details?.path === "string") {
            await auth.ensure(vault.vaultRoot,error.details.path,false);
          }
          throw error;
        }
      });
    },
  };
}

export type ArticleWrites = ReturnType<typeof authorizedWrites>;

export function createArticles(host: Host, versions: History) {
  const { session, context, requireVault, onBatch, vaultStatus, cachedTree, reread } = host;
  const withVaultWrite = articleWriter(host,versions);
  async function withVault<T>(run: (vault: VaultContext) => Promise<T>): Promise<T> {
    return run(await context());
  }

  function requireBinding(binding:string) {
    if (session.current() !== binding) throw new AppError("cancelled","内容仓库已切换，未保存");
  }

  async function readArticle(root: string, docPath: string): Promise<Doc> {
    return session.read(root, () => readDoc(root, docPath));
  }

  const writeArticle = (binding:string,docPath:string,body:string,version:string) => withVaultWrite(vault => {
    requireBinding(binding);
    return updateDoc(vault,docPath,{body},version);
  },docPath);

  const vault: Articles = {
      status: vaultStatus,
      tree: async (refresh = false) => (await cachedTree(refresh)).nodes,
      reread,
      readDoc: async (docPath) => readArticle(await requireVault(), docPath),
      guide: async () => readGuide(await requireVault()),
      async resolveAsset(repoRelPath) {
        const root = await requireVault();
        return session.read(root, () => resolveVaultAsset(root, repoRelPath));
      },
      saveDoc: (docPath, body, version) =>
        withVaultWrite(async (vault) => {
          const saved = await saveDoc(vault, docPath, body, version);
          // 重新创建的文章（K-3）：自己的写入不会触发监听，这里重读目录树，让它回到树上
          if (saved.recreated) {
            void onBatch(vault.vaultRoot, { changed: [docPath], removed: [], bulk: false, own: { changed: [], removed: [] } });
          }
          return saved;
        }, docPath),
      setDocProps: (docPath, patch, version) => withVaultWrite((vault) => setDocProps(vault, docPath, patch, version), docPath),
      createDoc: (sectionPath, name) => withVaultWrite((vault) => createDoc(vault, sectionPath, name)),
      renameDoc: (docPath, name) => withVaultWrite((vault) => renameDoc(vault, docPath, name), docPath, r => r.path),
      moveDoc: (docPath, sectionPath) => withVaultWrite((vault) => moveDoc(vault, docPath, sectionPath), docPath, r => r.path),
      trashDoc: (docPath) => withVaultWrite((vault) => trashDoc(vault, docPath), docPath, () => undefined),
      createSection: (parentPath, name) => withVaultWrite((vault) => createSection(vault, parentPath, name)),
      renameSection: (sectionPath, name) => withVaultWrite((vault) => renameSection(vault, sectionPath, name), sectionPath, r => r.path),
      moveSection: (sectionPath, parentPath) => withVaultWrite((vault) => moveSection(vault, sectionPath, parentPath), sectionPath, r => r.path),
      sectionImpact: input => withVault(vault => {
        requireBinding(input.binding);
        return sectionImpact(vault,input.path);
      }),
      removeSection: input => withVaultWrite(vault => {
        requireBinding(input.binding);
        return removeSection(vault,input);
      },input.path,result => input.action === "keep" ? result.folder : undefined),
      setSectionProps: (sectionPath, patch, version) => withVaultWrite((vault) => setSectionProps(vault, sectionPath, patch, version)),
  };
  return { vault, mcpWrites:authorizedWrites(withVaultWrite), writeArticle, readArticle };
}
