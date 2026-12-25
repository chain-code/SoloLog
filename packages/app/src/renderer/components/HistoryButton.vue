<script setup lang="ts">
import { ElButton } from "element-plus";
import { History } from "lucide-vue-next";
import { runCommand } from "../shell/commands.ts";
</script>

<template>
  <ElButton
    class="history-entry"
    text
    type="primary"
    :icon="History"
    @click="runCommand('history.open')"
  >
    版本历史
  </ElButton>
</template>

<style scoped>
.history-entry { margin-left:auto; flex:none; }
</style>
