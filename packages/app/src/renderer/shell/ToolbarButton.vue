<script setup lang="ts">
import { ElButton, ElTooltip } from "element-plus";
import { computed, type Component } from "vue";
import { availability, keysOf, runCommand } from "./commands.ts";

/**
 * 工具栏上执行一个登记过的命令的图标按钮（U-2；左边栏右上角的开关也是它）：
 * 不可用时是灰的，鼠标移上去显示原因；可用时显示命令名和快捷键。
 */
const props = defineProps<{ command: string; icon: Component; label: string; caption?: boolean }>();

const state = computed(() => availability(props.command));
const tip = computed(() => {
  if (state.value !== true) {
    return state.value;
  }
  const keys = keysOf(props.command);
  return keys ? `${props.label}（${keys}）` : props.label;
});
</script>

<template>
  <!-- 禁用的按钮收不到鼠标事件，提示挂在外面的 span 上 -->
  <ElTooltip
    :content="tip"
    :trigger="['hover', 'focus']"
    placement="bottom"
    :show-after="400"
  >
    <span class="toolbar-button-wrap">
      <ElButton
        class="toolbar-button"
        :class="{ caption }"
        text
        :aria-label="label"
        :disabled="state !== true"
        @click="runCommand(command)"
      >
        <component :is="icon" />
        <span
          v-if="caption"
          class="toolbar-label"
        >{{ label }}</span>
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
  color: var(--icon);
}

.toolbar-button :deep(svg) {
  width: 17px;
  height: 17px;
}

.toolbar-label {
  display: none;
}

@media (min-width: 1151px) {
  .toolbar-button.caption {
    width: auto;
    padding: 0 8px;
  }

  .toolbar-label {
    display: inline;
    margin-left: 5px;
  }
}
</style>
