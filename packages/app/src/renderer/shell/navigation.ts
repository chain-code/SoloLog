import { LIBRARIES, type LibraryKey, type ResourceRef, type ResourceSummary } from "@sololog/core/contract";
import { libraryKey } from "../stores/resourceUtils.ts";
import { Blocks, BookOpen, Bot, Github, SquareTerminal, Workflow } from "lucide-vue-next";
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";

export const LIBRARY_ICONS = { Blocks, BookOpen, Bot, Github, SquareTerminal, Workflow };

function buildQuery(path: string, anchor?: string): Record<string, string> {
  const query: Record<string, string> = {};
  if (path) {
    query.doc = path;
  }
  if (anchor) {
    query.anchor = anchor;
  }
  return query;
}

/** vue-router 的 hash 模式把前后有没有记录写在 history.state 里 */
function historyState(): { back?: unknown; forward?: unknown } {
  return (window.history.state ?? {}) as { back?: unknown; forward?: unknown };
}

/**
 * 导航记录（R-9）：当前文章和锚点记在路由的查询参数里（hash 模式），
 * 打开文章是 push（可以后退、前进），换锚点是 replace（不增加历史记录）。
 */
export function useNavigation() {
  const route = useRoute();
  const router = useRouter();
  const library = computed(() => LIBRARIES.find(({ key }) => key === route.name));
  const currentPath = computed(() => (typeof route.query.doc === "string" ? route.query.doc : ""));
  const currentAnchor = computed(() => (typeof route.query.anchor === "string" ? route.query.anchor : ""));
  // 依赖 route.fullPath：每次导航后重新读 history.state
  const canGoBack = computed(() => Boolean(route.fullPath) && Boolean(historyState().back));
  const canGoForward = computed(() => Boolean(route.fullPath) && Boolean(historyState().forward));

  return {
    library,
    inAbout: computed(() => route.name === "about"),
    inMemory: computed(() => route.name === "memory"),
    inAbilities: computed(() => route.name === "abilities"),
    inInbox: computed(() => route.name === "inbox"),
    inProjects: computed(() => route.name === "projects"),
    projectId: computed(() => typeof route.query.project === "string" ? route.query.project : ""),
    openProject: (project: string) => router.push({ name: "projects", query: { project } }),
    openPage: (name: LibraryKey | "abilities" | "memory" | "home" | "inbox" | "about") => router.push({ name }),
    openDraft: (id: string) => router.push({ name: "inbox", query: { draft: id } }),
    openResource: (item: ResourceRef & Partial<Pick<ResourceSummary, "path">>) => item.type === "article"
      ? router.push({ path: "/", query: buildQuery(item.path ?? "") })
      : router.push({ name: libraryKey(item.type), query: { [item.type]: item.id } }),
    currentPath,
    currentAnchor,
    canGoBack,
    canGoForward,
    openDoc: (path: string, anchor?: string) => router.push({ path: "/", query: buildQuery(path, anchor) }),
    replaceDoc: (path: string, anchor?: string) => router.replace({ path: "/", query: buildQuery(path, anchor) }),
    setAnchor: (anchor: string) => router.replace({ path: "/", query: buildQuery(currentPath.value, anchor) }),
    back: () => router.back(),
    forward: () => router.forward(),
  };
}
