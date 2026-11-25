<script setup lang="ts">
import { ElButton, ElTooltip } from "element-plus";
import { computed, type Component } from "vue";
import { availability, runCommand } from "./commands.ts";

/**
 * 工具栏上执行一个登记过的命令的图标按钮（U-2）：
 * 不可用时是灰的，鼠标移上去显示原因；可用时显示命令名和快捷键。
 */
const props = defineProps<{ command: string; icon: Component; label: string; hint?: string; active?: boolean }>();

const state = computed(() => availability(props.command));
const tip = computed(() => (state.value === true ? (props.hint ?? props.label) : state.value));
</script>

<template>
  <!-- 禁用的按钮收不到鼠标事件，提示挂在外面的 span 上 -->
  <ElTooltip
    :content="tip"
    placement="bottom"
    :show-after="400"
  >
    <span class="toolbar-button-wrap">
      <ElButton
        class="toolbar-button"
        :class="{ active }"
        text
        :aria-label="label"
        :disabled="state !== true"
        @click="runCommand(command)"
      >
        <component :is="icon" />
      </ElButton>
    </span>
  </ElTooltip>
</template>

<style scoped>
.toolbar-button-wrap {
  display: inline-flex;
}

.toolbar-button {
  width: 30px;
  height: 28px;
  padding: 0;
  border-radius: var(--radius-sm);
  color: var(--text-secondary);
  font-size: 17px;
}

.toolbar-button :deep(svg) {
  width: 17px;
  height: 17px;
}

.toolbar-button:not(.is-disabled):hover,
.toolbar-button.active {
  background: var(--hover);
  color: var(--text);
}

.toolbar-button.is-disabled {
  color: var(--text-tertiary);
  background: transparent;
}
</style>
