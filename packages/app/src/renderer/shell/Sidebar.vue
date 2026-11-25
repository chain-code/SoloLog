<script setup lang="ts">
import { ElSegmented } from "element-plus";
import LibraryPanel from "../features/library/LibraryPanel.vue";
import SearchPanel from "../features/search/SearchPanel.vue";
import TagsPanel from "../features/search/TagsPanel.vue";
import { type SidebarTab, useSearchStore } from "../stores/search.ts";
import { useVaultStore } from "../stores/vault.ts";

/** 左边栏（U-1）：顶部是知识库名称（点它回首页），下面是页签「文库」「搜索」「标签」 */
defineProps<{ activePath: string }>();
const emit = defineEmits<{ open: [path: string] }>();
const vault = useVaultStore();
const search = useSearchStore();

const tabs: Array<{ label: string; value: SidebarTab }> = [
  { label: "文库", value: "library" },
  { label: "搜索", value: "search" },
  { label: "标签", value: "tags" },
];
</script>

<template>
  <div class="sidebar chrome">
    <div class="sidebar-header drag-region">
      <button
        type="button"
        class="vault-name"
        title="回到首页"
        @click="emit('open', '')"
      >
        <img
          src="/logo.png"
          alt=""
        >
        <span>{{ vault.vaultName }}</span>
      </button>
    </div>
    <div class="sidebar-tabs">
      <ElSegmented
        v-model="search.tab"
        class="tabs"
        size="small"
        block
        :options="tabs"
      />
    </div>
    <LibraryPanel
      v-show="search.tab === 'library'"
      class="sidebar-body"
      :active-path="activePath"
      @open="emit('open', $event)"
    />
    <SearchPanel
      v-if="search.tab === 'search'"
      class="sidebar-body"
    />
    <TagsPanel
      v-if="search.tab === 'tags'"
      class="sidebar-body"
    />
  </div>
</template>

<style scoped>
.sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.sidebar-header {
  display: flex;
  align-items: center;
  height: var(--toolbar-height);
  flex: none;
  padding: 0 12px;
}

/* macOS 的红绿灯按钮在左上角，名字放在它右边 */
:global(html.platform-darwin) .sidebar-header {
  padding-left: 84px;
}

.vault-name {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  padding: 4px 6px;
}

.vault-name:hover {
  background: var(--hover);
}

.vault-name img {
  width: 20px;
  height: 20px;
  border-radius: 5px;
}

.vault-name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-tabs {
  flex: none;
  padding: 0 12px 8px;
}

.sidebar-body {
  flex: 1;
  min-height: 0;
}
</style>
