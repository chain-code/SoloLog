<script setup lang="ts">
import { ElTabPane, ElTabs } from "element-plus";
import { computed, watch } from "vue";
import PropertiesPanel from "../features/editor/PropertiesPanel.vue";
import OutlinePanel from "../features/reader/OutlinePanel.vue";
import { type InspectorTab, useUiStore } from "../stores/ui.ts";
import Relations from "../components/Relations.vue";
import { useResourcesStore } from "../stores/resources.ts";
import { useDocStore } from "../stores/doc.ts";

/** 文库右边栏仅显示适用的大纲和属性，AI 助手由全局抽屉承载。 */
const props = defineProps<{ outline: boolean; properties: boolean }>();
const emit = defineEmits<{ select: [id: string] }>();
const ui = useUiStore();
const docs = useDocStore();
const catalog = useResourcesStore();
const article = computed(() => catalog.items.find(item => item.type === "article" && item.path === docs.doc?.path));

const tabs = computed(() =>
  [
    { label: "大纲", value: "outline" as InspectorTab, enabled: props.outline },
    { label: "属性", value: "properties" as InspectorTab, enabled: props.properties },
  ].filter((tab) => tab.enabled),
);
const current = computed<InspectorTab>(() =>
  tabs.value.some((tab) => tab.value === ui.inspectorTab) ? ui.inspectorTab : (tabs.value[0]?.value ?? "outline"),
);

watch(
  () => props.properties,
  (available) => {
    if (!available && ui.inspectorTab === "properties") {
      ui.inspectorTab = "outline";
    }
  },
);
</script>

<template>
  <div class="inspector chrome">
    <ElTabs
      class="inspector-header"
      :model-value="current"
      @update:model-value="(value) => (ui.inspectorTab = value as InspectorTab)"
    >
      <ElTabPane
        v-for="tab in tabs"
        :key="tab.value"
        :label="tab.label"
        :name="tab.value"
      />
    </ElTabs>
    <div class="inspector-body">
      <OutlinePanel
        v-if="current === 'outline'"
        @select="emit('select', $event)"
      />
      <template v-else-if="current === 'properties'">
        <PropertiesPanel />
        <template v-if="article">
          <h3>关联资源</h3>
          <Relations
            :key="article.id"
            :item="article"
          />
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.inspector {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.inspector-header {
  flex: none;
  margin: 10px 12px;
}

.inspector-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 12px 16px;
}

</style>
