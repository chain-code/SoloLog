<script setup lang="ts">
import { ElAlert, ElButton } from "element-plus";
import { computed, ref } from "vue";
import { api, messageOf } from "../../api/index.ts";
import { useVaultStore } from "../../stores/vault.ts";

/** K-2 首次使用：还没有设置内容仓库，或设置的路径已经不能用。macOS 欢迎窗口的样子 */
const vault = useVaultStore();
const busy = ref(false);
const error = ref("");

const configuredPath = computed(() => vault.view?.vault.path ?? "");
const problems = computed(() => (configuredPath.value ? (vault.view?.vault.problems ?? []) : []));

async function choose(): Promise<void> {
  error.value = "";
  busy.value = true;
  try {
    const folder = await api.settings.pickFolder.mutate({ title: "选择内容仓库" });
    if (folder) {
      await vault.save({ vaultPath: folder });
    }
  } catch (failure) {
    error.value = messageOf(failure, "设置内容仓库失败");
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <main class="onboarding">
    <!-- 没有标题栏：顶部这一条用来拖动窗口 -->
    <div class="onboarding-titlebar drag-region" />
    <section class="welcome chrome">
      <img
        src="/logo.png"
        alt=""
        class="logo"
      >
      <h1>欢迎使用 SoloLog</h1>
      <p class="intro">
        先打开博客的内容仓库：里面要有 <code>docs</code> 目录和首页文件 <code>_index.md</code>。
      </p>
      <ElAlert
        v-if="problems.length > 0"
        class="notice"
        type="warning"
        :title="`现在设置的 ${configuredPath} 不能用：`"
        :closable="false"
        show-icon
      >
        <ul>
          <li
            v-for="problem in problems"
            :key="problem"
          >
            {{ problem }}
          </li>
        </ul>
      </ElAlert>
      <ElAlert
        v-if="vault.loadError || error"
        class="notice"
        type="error"
        :title="vault.loadError || error"
        :closable="false"
        show-icon
      />
      <ElButton
        type="primary"
        size="large"
        :loading="busy"
        @click="choose"
      >
        选择内容仓库
      </ElButton>
    </section>
  </main>
</template>

<style scoped>
.onboarding {
  position: relative;
  display: grid;
  place-items: center;
  height: 100vh;
  padding: 24px;
  background: var(--window-bg);
}

.onboarding-titlebar {
  position: absolute;
  inset: 0 0 auto;
  height: var(--toolbar-height);
}

.welcome {
  width: min(420px, 100%);
  text-align: center;
}

.logo {
  width: 72px;
  height: 72px;
  border-radius: 16px;
}

h1 {
  margin: 16px 0 6px;
  font-size: 22px;
  font-weight: 600;
}

.intro {
  margin: 0 0 20px;
  color: var(--text-secondary);
}

code {
  border-radius: 4px;
  background: var(--control-bg);
  padding: 1px 5px;
  font-size: var(--font-size-small);
}

.notice {
  margin-bottom: 16px;
  text-align: left;
}

.notice ul {
  margin: 4px 0 0;
  padding-left: 18px;
}
</style>
