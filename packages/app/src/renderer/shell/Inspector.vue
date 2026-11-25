<script setup lang="ts">
import { ElSegmented } from "element-plus";
import { computed, watch } from "vue";
import AssistantPanel from "../features/assistant/AssistantPanel.vue";
import PropertiesPanel from "../features/editor/PropertiesPanel.vue";
import OutlinePanel from "../features/reader/OutlinePanel.vue";
import LinksPanel from "../features/search/LinksPanel.vue";
import { type InspectorTab, useUiStore } from "../stores/ui.ts";

/**
 * 右边栏（U-1）：页签「大纲」「属性」「链接」「AI 助手」。首页和特殊目录页没有大纲；「属性」只在编辑模式下有，首页没有；
 * 首页没有链接；「AI 助手」（A-2）一直都有。选中的页签记在 ui 里（命令「AI 助手」直接切过来）。
 */
const props = defineProps<{ outline: boolean; properties: boolean; links: boolean; path: string }>();
const emit = defineEmits<{ select: [id: string] }>();
const ui = useUiStore();

const tabs = computed(() =>
  [
    { label: "大纲", value: "outline" as InspectorTab, enabled: props.outline },
    { label: "属性", value: "properties" as InspectorTab, enabled: props.properties },
    { label: "链接", value: "links" as InspectorTab, enabled: props.links },
    { label: "AI 助手", value: "assistant" as InspectorTab, enabled: true },
  ].filter((tab) => tab.enabled),
);
const current = computed<InspectorTab>(() =>
  tabs.value.some((tab) => tab.value === ui.inspectorTab) ? ui.inspectorTab : (tabs.value[0]?.value ?? "assistant"),
);

// 一进编辑模式就有属性页签；回到阅读模式时落回大纲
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
    <div class="inspector-header">
      <ElSegmented
        :model-value="current"
        size="small"
        block
        :options="tabs.map(({ label, value }) => ({ label, value }))"
        @update:model-value="(value) => (ui.inspectorTab = value as InspectorTab)"
      />
    </div>
    <div :class="['inspector-body', { 'is-assistant': current === 'assistant' }]">
      <OutlinePanel
        v-if="current === 'outline'"
        @select="emit('select', $event)"
      />
      <PropertiesPanel v-else-if="current === 'properties'" />
      <LinksPanel
        v-else-if="current === 'links'"
        :path="path"
      />
      <AssistantPanel v-else />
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
  padding: 12px 12px 6px;
}

.inspector-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 16px;
}

/* AI 助手自己管滚动（消息列表滚、输入框固定在下面） */
.inspector-body.is-assistant {
  overflow: hidden;
  padding-bottom: 8px;
}
</style>
