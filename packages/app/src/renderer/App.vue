<script setup lang="ts">
import { ElConfigProvider, vLoading } from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import { onMounted } from "vue";
import OnboardingPage from "./features/onboarding/OnboardingPage.vue";
import SettingsDialog from "./features/settings/SettingsDialog.vue";
import AppShell from "./shell/AppShell.vue";
import { useVaultStore } from "./stores/vault.ts";

const vault = useVaultStore();

onMounted(() => {
  void vault.init();
});
</script>

<template>
  <!-- X-4：Element Plus 组件里的文字用中文 -->
  <ElConfigProvider :locale="zhCn">
    <div
      v-if="!vault.loaded"
      v-loading="true"
      class="app-loading drag-region"
      element-loading-text="正在打开…"
    />
    <template v-else-if="!vault.ready">
      <OnboardingPage />
      <SettingsDialog />
    </template>
    <AppShell v-else />
  </ElConfigProvider>
</template>

<style scoped>
.app-loading {
  height: 100vh;
  background: var(--window-bg);
}
</style>
