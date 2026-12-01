<script setup lang="ts">
import { ElAlert, ElButton } from "element-plus";
import { useUiStore } from "../stores/ui.ts";

/**
 * U-3：操作的结果浮在正文上方，新的替换旧的；有的带一个操作（如存为文章后的「打开」）。
 * 成功的 4 秒后收起（stores/ui.ts），失败的一直留着。
 */
const ui = useUiStore();
</script>

<template>
  <div class="message-layer">
    <ElAlert
      v-if="ui.message"
      :key="`${ui.message.tone}:${ui.message.text}`"
      class="message-bar"
      :type="ui.message.tone"
      show-icon
      @close="ui.clearMessage()"
    >
      <template #title>
        <span class="message-text">{{ ui.message.text }}</span>
        <ElButton
          v-if="ui.message.action"
          class="message-action"
          link
          type="primary"
          @click="ui.message.action.run()"
        >
          {{ ui.message.action.label }}
        </ElButton>
      </template>
    </ElAlert>
  </div>
</template>

<style scoped>
/* 只有消息本身挡鼠标，两边的正文照样能点 */
.message-layer {
  position: absolute;
  z-index: 20;
  top: 10px;
  right: 16px;
  left: 16px;
  display: flex;
  justify-content: center;
  pointer-events: none;
}

.message-bar {
  width: auto;
  max-width: 560px;
  padding: 8px 36px 8px 12px;
  border-radius: var(--radius-panel);
  background: var(--popover-bg);
  box-shadow: var(--shadow-popover);
  pointer-events: auto;
  animation: message-in 0.16s ease;
}

.message-bar :deep(.el-alert__title) {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: var(--font-size-ui);
}

.message-bar :deep(.el-alert__close-btn) {
  top: 11px;
  right: 12px;
}

.message-text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.message-action {
  flex: none;
}

@keyframes message-in {
  from {
    opacity: 0;
    transform: translateY(-6px);
  }
}
</style>
