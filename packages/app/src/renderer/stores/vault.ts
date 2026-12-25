import type { CommandInput, SettingsView, TreeNode } from "@sololog/core/contract";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, messageOf } from "../api/index.ts";
import { articleChoices } from "./treeUtils.ts";

/** 文库：设置与内容仓库的状态、目录树、展开状态 */
export const useVaultStore = defineStore("vault", () => {
  const view = ref<SettingsView | null>(null);
  const loaded = ref(false);
  const loadError = ref("");
  const tree = ref<TreeNode[]>([]);
  const articles = computed(() => articleChoices(tree.value));
  const treeError = ref("");
  /** 展开的目录；ElTree 换数据（重新加载）时按它恢复 */
  const openKeys = ref<Set<string>>(new Set());

  const ready = computed(() => view.value?.vault.ok === true);
  const vaultName = computed(() => view.value?.settings.vaultName || "Soulmate");

  async function loadSettings(): Promise<boolean> {
    try {
      view.value = await api.settings.get.query();
      loadError.value = "";
      return true;
    } catch (error) {
      loadError.value = messageOf(error, "读取设置失败");
      return false;
    }
  }

  async function init(): Promise<void> {
    await loadSettings();
    loaded.value = true;
  }

  async function loadTree(refresh: boolean | "all" = false, scope?:CommandInput<"vault.reread">): Promise<boolean> {
    try {
      tree.value = refresh === "all" ? await api.vault.reread.mutate(scope) : await api.vault.tree.query({ refresh });
      treeError.value = "";
      return true;
    } catch (error) {
      treeError.value = messageOf(error, "读取目录失败");
      return false;
    }
  }

  async function save(patch: CommandInput<"settings.save">): Promise<SettingsView> {
    view.value = await api.settings.save.mutate(patch);
    return view.value;
  }

  function expand(keys: string[]): void {
    if (keys.every((key) => openKeys.value.has(key))) {
      return;
    }
    openKeys.value = new Set([...openKeys.value, ...keys]);
  }

  function collapse(key: string): void {
    if (!openKeys.value.has(key)) {
      return;
    }
    const next = new Set(openKeys.value);
    next.delete(key);
    openKeys.value = next;
  }

  function resetOpenKeys(keys: Set<string>): void {
    openKeys.value = keys;
  }

  return {
    view,
    loaded,
    loadError,
    tree,
    articles,
    treeError,
    openKeys,
    ready,
    vaultName,
    init,
    loadSettings,
    loadTree,
    save,
    expand,
    collapse,
    resetOpenKeys,
  };
});
