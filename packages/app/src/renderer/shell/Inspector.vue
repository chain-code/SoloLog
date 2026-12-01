<script setup lang="ts">
import { ElTabPane, ElTabs } from "element-plus";
import { computed, watch } from "vue";
import AssistantPanel from "../features/assistant/AssistantPanel.vue";
import PropertiesPanel from "../features/editor/PropertiesPanel.vue";
import OutlinePanel from "../features/reader/OutlinePanel.vue";
import { type InspectorTab, useUiStore } from "../stores/ui.ts";

/**
 * 右边栏（U-1）：页签「大纲」「属性」「AI 助手」。首页和特殊目录页没有大纲；「属性」除了首页都有
 * （特殊目录页的是目录属性，L-12）；「AI 助手」（A-2）一直都有。选中的页签记在 ui 里（命令「AI 助手」直接切过来）。
 */
const props = defineProps<{ outline: boolean; properties: boolean }>();
const emit = defineEmits<{ select: [id: string] }>();
const ui = useUiStore();

const tabs = computed(() =>
  [
    { label: "大纲", value: "outline" as InspectorTab, enabled: props.outline },
    { label: "属性", value: "properties" as InspectorTab, enabled: props.properties },
    { label: "AI 助手", value: "assistant" as InspectorTab, enabled: true },
  ].filter((tab) => tab.enabled),
);
const current = computed<InspectorTab>(() =>
  tabs.value.some((tab) => tab.value === ui.inspectorTab) ? ui.inspectorTab : (tabs.value[0]?.value ?? "assistant"),
);

// 到了没有属性页签的首页时落回大纲（首页也没有大纲，显示的是「AI 助手」）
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
    <div :class="['inspector-body', { 'is-assistant': current === 'assistant' }]">
      <OutlinePanel
        v-if="current === 'outline'"
        @select="emit('select', $event)"
      />
      <PropertiesPanel v-else-if="current === 'properties'" />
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
  margin: 10px 12px;
}

.inspector-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 2px 12px 16px;
}

/* AI 助手自己管滚动（消息列表滚、输入框固定在下面） */
.inspector-body.is-assistant {
  overflow: hidden;
  padding-bottom: 12px;
}
</style>
