<script setup lang="ts">
import { ElSwitch, ElTooltip } from "element-plus";
import { Globe, Lock } from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{ modelValue: boolean; inherited?: boolean; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: boolean]; change: [value: boolean] }>();
const hint = computed(() => props.inherited
  ? "受上级私有目录限制，即使关闭私有也不会发布"
  : props.modelValue ? "私有，不参与发布。已发布的旧版仍需撤下" : "公开，允许下次发布");
function change(value: boolean | string | number): void {
  emit("update:modelValue", Boolean(value));
  emit("change", Boolean(value));
}
</script>

<template>
  <ElTooltip
    :content="hint"
    :trigger="['hover', 'focus']"
  >
    <span class="visibility">
      <Lock
        v-if="inherited || modelValue"
        :size="14"
      />
      <Globe
        v-else
        :size="14"
      />
      {{ inherited ? "上级私有" : modelValue ? "私有" : "公开" }}
      <ElSwitch
        :model-value="modelValue"
        :disabled="disabled"
        aria-label="私有"
        @keydown.space.prevent.stop="!disabled && change(!modelValue)"
        @change="change"
      />
    </span>
  </ElTooltip>
</template>

<style scoped>
.visibility {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  color: var(--text-secondary);
  font-size: var(--font-size-ui);
}
</style>
