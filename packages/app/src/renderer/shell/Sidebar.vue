<script setup lang="ts">
import { ElTabPane, ElTabs } from "element-plus";
import { PanelLeft } from "lucide-vue-next";
import LibraryPanel from "../features/library/LibraryPanel.vue";
import SearchPanel from "../features/search/SearchPanel.vue";
import { type SidebarTab, useSearchStore } from "../stores/search.ts";
import { useVaultStore } from "../stores/vault.ts";
import { isMacPlatform } from "./commands.ts";
import ToolbarButton from "./ToolbarButton.vue";

/**
 * 左边栏（U-1）：顶部是知识库名称（点它回首页，在首页时高亮）和边栏的开关，下面是页签「文库」「搜索」。
 * macOS 的红绿灯按钮占着左上角，名称放到下面一行；Windows 的名称就在顶上。
 */
defineProps<{ activePath: string }>();
const emit = defineEmits<{ open: [path: string] }>();
const vault = useVaultStore();
const search = useSearchStore();
const mac = isMacPlatform();

const tabs: Array<{ label: string; value: SidebarTab }> = [
  { label: "文库", value: "library" },
  { label: "搜索", value: "search" },
];
</script>

<template>
  <div class="sidebar chrome">
    <div class="sidebar-header drag-region">
      <span
        v-if="mac"
        class="space"
      />
      <button
        v-else
        type="button"
        :class="['vault-name', { active: activePath === '' }]"
        title="回到首页"
        @click="emit('open', '')"
      >
        <img
          src="/logo.png"
          alt=""
        >
        <span>{{ vault.vaultName }}</span>
      </button>
      <ToolbarButton
        command="view.sidebar"
        :icon="PanelLeft"
        label="显示 / 隐藏左边栏"
      />
    </div>
    <button
      v-if="mac"
      type="button"
      :class="['vault-name vault-row', { active: activePath === '' }]"
      title="回到首页"
      @click="emit('open', '')"
    >
      <img
        src="/logo.png"
        alt=""
      >
      <span>{{ vault.vaultName }}</span>
    </button>
    <ElTabs
      class="sidebar-tabs"
      :model-value="search.tab"
      @update:model-value="(value) => (search.tab = value as SidebarTab)"
    >
      <ElTabPane
        v-for="tab in tabs"
        :key="tab.value"
        :label="tab.label"
        :name="tab.value"
      />
    </ElTabs>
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
  gap: 8px;
  height: var(--toolbar-height);
  flex: none;
  padding: 0 10px 0 8px;
}

.space {
  flex: 1;
}

.vault-name {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text);
  font: inherit;
  font-weight: 600;
  text-align: left;
}

.vault-name:hover {
  background: var(--hover);
}

.vault-name.active {
  background: var(--selected);
}

.vault-row {
  flex: none;
  margin: 0 10px 6px;
}

.vault-name img {
  width: 18px;
  height: 18px;
  flex: none;
}

.vault-name span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-tabs {
  flex: none;
  margin: 0 12px 8px;
}

.sidebar-body {
  flex: 1;
  min-height: 0;
}
</style>
