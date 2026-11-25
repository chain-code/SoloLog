import type { IndexStatus } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { ref } from "vue";
import { api } from "../api/index.ts";

/** 左边栏的页签（U-1） */
export type SidebarTab = "library" | "search" | "tags";

/**
 * 搜索（S-1～S-3）：索引的状态（主进程推来的进度）、左边栏当前的页签、搜索框里的字（换页签时留着）。
 * focusSearch 每加一次，搜索页签就把焦点放进搜索框（Ctrl+Shift+F）。
 */
export const useSearchStore = defineStore("search", () => {
  const status = ref<IndexStatus>({ ready: false, done: 0, total: 0 });
  const tab = ref<SidebarTab>("library");
  const query = ref("");
  /** S-7：「语义」开关 */
  const semantic = ref(false);
  const focusSearch = ref(0);
  /** 索引有变化（建好了、更新了）时加一：标签、链接的列表跟着重读 */
  const revision = ref(0);

  function connect(): () => void {
    const subscription = api.search.onProgress.subscribe(undefined, {
      onData: (next) => {
        status.value = next as IndexStatus;
        if (status.value.ready) {
          revision.value += 1;
        }
      },
    });
    void api.search.status.query().then(
      (next) => {
        status.value = next;
      },
      () => undefined,
    );
    return () => subscription.unsubscribe();
  }

  function openSearch(): void {
    tab.value = "search";
    focusSearch.value += 1;
  }

  return { status, tab, query, semantic, focusSearch, revision, connect, openSearch };
});
