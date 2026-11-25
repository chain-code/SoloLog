<script setup lang="ts">
import { ElAlert, ElButton } from "element-plus";
import { useUiStore } from "../stores/ui.ts";

/** U-3：操作的结果显示在正文上方，新的替换旧的；有的带一个操作（如快速记录后的「打开」） */
const ui = useUiStore();
</script>

<template>
  <ElAlert
    v-if="ui.message"
    :key="`${ui.message.tone}:${ui.message.text}`"
    class="message-bar"
    :type="ui.message.tone"
    :title="ui.message.text"
    show-icon
    @close="ui.clearMessage()"
  >
    <ElButton
      v-if="ui.message.action"
      class="message-action"
      size="small"
      text
      type="primary"
      @click="ui.message.action.run()"
    >
      {{ ui.message.action.label }}
    </ElButton>
  </ElAlert>
</template>

<style scoped>
.message-bar {
  margin: 0 0 16px;
}

.message-action {
  margin-top: 2px;
  padding: 0;
}
</style>
