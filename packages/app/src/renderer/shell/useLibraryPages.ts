import { type TreeNode, ABOUT_PATH, isStandalonePage } from "@sololog/core/contract";
import { computed, ref, watch } from "vue";
import { api, messageOf } from "../api/index.ts";
import { useDocStore } from "../stores/doc.ts";
import { articleChoices, findNode, hasDocument, libraryNodes } from "../stores/treeUtils.ts";
import { useUiStore } from "../stores/ui.ts";
import { useVaultStore } from "../stores/vault.ts";

function firstArticle(nodes: TreeNode[]) {
  const [article] = articleChoices(libraryNodes(nodes));
  return article ? article.path : "";
}

/** RES-06、07。旧入口仍指向原文件，文库默认落在一篇有效文章上。 */
export function useLibraryPages() {
  const vault = useVaultStore();
  const docs = useDocStore();
  const recent = ref("");
  const first = computed(() => firstArticle(vault.tree));
  function preferred() {
    return findNode(vault.tree, recent.value)?.type === "article" ? recent.value : first.value;
  }

  watch(() => docs.doc, doc => {
    if (doc?.kind === "article") recent.value = doc.path;
  });

  function destination(target: string) {
    if (!target && preferred()) return { name: "docs", query: { doc: preferred() } };
    if (!isStandalonePage(target)) return;
    if (target === ABOUT_PATH) return { name: "about" };
    return { name: "bookmarks" };
  }

  return { recent, preferred, destination, ...useAbout() };
}

function useAbout() {
  const vault = useVaultStore();
  const ui = useUiStore();
  const hasAbout = computed(() => hasDocument(vault.tree, ABOUT_PATH));
  async function startAbout() {
    try {
      await api.section.create.mutate({ parent: "", name: "about" });
      if (!await vault.loadTree(true)) ui.error(vault.treeError);
    } catch (error) {
      ui.error(messageOf(error));
    }
  }

  return { hasAbout, startAbout };
}

export async function openResourceLink(url:string) {
  try {
    await api.shell.openExternal.mutate({url});
  } catch (error) {
    useUiStore().error(messageOf(error));
  }
}
