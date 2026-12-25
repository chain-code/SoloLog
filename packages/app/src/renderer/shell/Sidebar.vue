<script setup lang="ts">
import AbilityTree from "../features/library/AbilityTree.vue";
import ResourceTree from "../features/resources/ResourceTree.vue";
import type { LIBRARIES } from "@sololog/core/contract";
import { ElTabPane, ElTabs } from "element-plus";
import { PanelLeft } from "lucide-vue-next";
import LibraryPanel from "../features/library/LibraryPanel.vue";
import SearchPanel from "../features/search/SearchPanel.vue";
import { type SidebarTab, useSearchStore } from "../stores/search.ts";
import ToolbarButton from "./ToolbarButton.vue";
import FolderButton from "./FolderButton.vue";

/**
 * U-1、WS-07：各库统一提供当前目录新建入口与本库搜索。
 */
defineProps<{
  activePath: string;
  library?: (typeof LIBRARIES)[number];
}>();
const emit = defineEmits<{ open: [path: string]; create: [folder: string, fixed:boolean] }>();
const search = useSearchStore();


const tabs: Array<{ label: string; value: SidebarTab }> = [
  { label: "文库", value: "library" },
  { label: "搜索", value: "search" },
];
</script>

<template>
  <div class="sidebar chrome">
    <div class="sidebar-header">
      <b
        class="space"
        :role="library ? undefined : 'heading'"
        :aria-level="library ? undefined : 2"
      >{{ library?.title ?? "能力库" }}</b>
      <FolderButton
        :ability="library ? undefined : true"
        @create="emit('create', $event, false)"
      />
      <ToolbarButton
        command="view.sidebar"
        :icon="PanelLeft"
        label="显示 / 隐藏左边栏"
      />
    </div>
    <AbilityTree v-if="!library" />
    <ResourceTree
      v-else-if="library.key !== 'docs'"
      :library-key="library.key"
      @create="emit('create', $event, true)"
    />
    <ElTabs
      v-else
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
      v-if="library?.key === 'docs'"
      v-show="search.tab === 'library'"
      class="sidebar-body"
      :active-path="activePath"
      @open="emit('open', $event)"
    />
    <SearchPanel
      v-if="library?.key === 'docs' && search.tab === 'search'"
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
  min-width: 0;
  padding-left: 4px;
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
